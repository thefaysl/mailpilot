#![allow(dead_code)] // each test binary uses a different part
#![allow(clippy::too_many_arguments, clippy::type_complexity)]
pub mod gmail;
pub mod openinbox;

use harbor_core::provider::{Changes, Folder, MessageRecord, StoreError, SyncStore};
use serde_json::Value;
use std::collections::BTreeMap;

/// A recorded (scrubbed) response, shared with the TypeScript tests.
pub fn fixture(name: &str) -> Value {
    let path = format!("{}/../../tests/fixtures/{name}.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))).unwrap()
}

pub fn body_of(name: &str) -> Value {
    fixture(name)["body"].clone()
}

/// The cache semantics the SQLite store must have, in memory.
#[derive(Default)]
pub struct MemoryStore {
    pub cursor: Option<String>,
    pub labels: Vec<Folder>,
    pub messages: BTreeMap<String, MessageRecord>,
    pub applies: usize,
}

impl SyncStore for MemoryStore {
    fn cursor(&self) -> Option<String> {
        self.cursor.clone()
    }

    fn apply(&mut self, c: Changes) -> Result<(), StoreError> {
        if c.replace {
            self.messages.clear();
        }
        self.labels = c.labels;
        for m in c.upserts {
            self.messages.insert(m.id.clone(), m);
        }
        for id in c.deletes {
            self.messages.remove(&id);
        }
        if let Some(keep) = c.keep_only {
            self.messages.retain(|id, _| keep.contains(id));
        }
        self.cursor = Some(c.cursor);
        self.applies += 1;
        Ok(())
    }
}

impl MemoryStore {
    /// Inbox ids, newest first.
    pub fn inbox(&self) -> Vec<String> {
        let mut rows: Vec<&MessageRecord> = self
            .messages
            .values()
            .filter(|m| m.label_ids.iter().any(|l| l == "INBOX") && !m.label_ids.iter().any(|l| l == "TRASH"))
            .collect();
        rows.sort_by(|a, b| b.date.cmp(&a.date).then_with(|| a.id.cmp(&b.id)));
        rows.into_iter().map(|m| m.id.clone()).collect()
    }
}
