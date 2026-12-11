//! Bounded initial download, then history-based incremental sync. Expired history → download again and replace the
//! account's cache. Every write goes through one `store.apply` with the new cursor, so a failure before it leaves the
//! previous state and cursor intact.
use super::client::{GmailClient, TokenSource};
use super::parse::to_record;
use crate::http::Http;
use crate::provider::{Changes, Found, MessageRecord, ProviderError, SyncKind, SyncResult, SyncStore};
use futures_util::{StreamExt, TryStreamExt, stream};
use std::collections::BTreeSet;

pub const INITIAL_LIMIT: usize = 300;

/// A record, or the id of a message deleted in the meantime.
async fn fetch<H: Http, T: TokenSource>(client: &GmailClient<H, T>, id: String) -> Result<Result<MessageRecord, String>, ProviderError> {
    match client.metadata(&id).await {
        Ok(m) => Ok(Ok(to_record(&m))),
        Err(ProviderError::NotFound) => Ok(Err(id)),
        Err(e) => Err(e),
    }
}

async fn fetch_records<H: Http, T: TokenSource>(client: &GmailClient<H, T>, ids: Vec<String>) -> Result<(Vec<MessageRecord>, Vec<String>), ProviderError> {
    let results: Vec<_> = stream::iter(ids.into_iter().map(|id| fetch(client, id))).buffered(5).try_collect().await?;
    let (mut records, mut gone) = (Vec::new(), Vec::new());
    for r in results {
        match r {
            Ok(record) => records.push(record),
            Err(id) => gone.push(id),
        }
    }
    Ok((records, gone))
}

pub async fn search_gmail<H: Http, T: TokenSource>(client: &GmailClient<H, T>, query: &str, page: Option<&str>, limit: usize) -> Result<Found, ProviderError> {
    let list = client.list_messages(Some(query), page, limit).await?;
    let ids = list.messages.into_iter().map(|m| m.id).collect();
    Ok(Found {
        records: fetch_records(client, ids).await?.0,
        next: list.next_page_token,
    })
}

async fn initial<H: Http, T: TokenSource>(client: &GmailClient<H, T>, store: &mut dyn SyncStore, limit: usize, replace: bool) -> Result<usize, ProviderError> {
    // Take the cursor first: anything changing while we download is replayed by the next incremental sync.
    let cursor = client.profile().await?.history_id;
    let labels = client.labels().await?;
    let mut ids = Vec::new();
    let mut page: Option<String> = None;
    loop {
        let res = client.list_messages(None, page.as_deref(), 500.min(limit - ids.len())).await?;
        ids.extend(res.messages.into_iter().map(|m| m.id));
        page = res.next_page_token;
        if page.is_none() || ids.len() >= limit {
            break;
        }
    }
    ids.truncate(limit);
    let (records, _) = fetch_records(client, ids).await?;
    let count = records.len();
    store.apply(Changes {
        labels,
        upserts: records,
        cursor,
        replace,
        ..Changes::default()
    })?;
    Ok(count)
}

pub async fn sync_gmail<H: Http, T: TokenSource>(client: &GmailClient<H, T>, store: &mut dyn SyncStore, limit: usize) -> Result<SyncResult, ProviderError> {
    let Some(cursor) = store.cursor() else {
        return Ok(SyncResult {
            kind: SyncKind::Initial,
            upserted: initial(client, store, limit, false).await?,
            deleted: 0,
        });
    };
    let (mut touched, mut deleted) = (BTreeSet::new(), BTreeSet::new());
    let mut page: Option<String> = None;
    let next = loop {
        let res = match client.history(&cursor, page.as_deref()).await {
            Ok(res) => res,
            // History expired (Gmail keeps about a week): download again; the old cache stays until that succeeds.
            Err(ProviderError::NotFound) => {
                return Ok(SyncResult {
                    kind: SyncKind::Resync,
                    upserted: initial(client, store, limit, true).await?,
                    deleted: 0,
                });
            }
            Err(e) => return Err(e),
        };
        for h in res.history {
            let wrapped = h.messages_added.into_iter().chain(h.labels_added).chain(h.labels_removed).map(|w| w.message);
            touched.extend(h.messages.into_iter().chain(wrapped).map(|m| m.id));
            deleted.extend(h.messages_deleted.into_iter().map(|w| w.message.id));
        }
        page = res.next_page_token;
        if page.is_none() {
            break res.history_id;
        }
    };
    let ids: Vec<String> = touched.difference(&deleted).cloned().collect();
    let (records, gone) = fetch_records(client, ids).await?;
    let deletes: Vec<String> = deleted.into_iter().chain(gone).collect();
    let result = SyncResult {
        kind: SyncKind::Incremental,
        upserted: records.len(),
        deleted: deletes.len(),
    };
    store.apply(Changes {
        labels: client.labels().await?,
        upserts: records,
        deletes,
        cursor: next,
        ..Changes::default()
    })?;
    Ok(result)
}
