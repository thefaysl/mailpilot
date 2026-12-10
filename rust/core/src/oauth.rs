//! Google OAuth for an installed (public) client: PKCE S256. Google's token endpoint still requires the Desktop
//! client's secret, which Google treats as non-confidential.
use crate::http::{Http, Method, Request};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use sha2::{Digest, Sha256};
use url::Url;
use url::form_urlencoded::Serializer;

pub struct Endpoints {
    pub auth: &'static str,
    pub token: &'static str,
}

pub const GOOGLE: Endpoints = Endpoints {
    auth: "https://accounts.google.com/o/oauth2/v2/auth",
    token: "https://oauth2.googleapis.com/token",
};

/// gmail.modify: read, label changes, trash, drafts and send. It does not allow permanent deletion.
pub const SCOPES: &str = "openid email https://www.googleapis.com/auth/gmail.modify";

/// A short machine code only (e.g. `invalid_grant`), never response bodies or tokens.
#[derive(Debug, PartialEq)]
pub struct OAuthError(pub String);

fn err<T>(code: &str) -> Result<T, OAuthError> {
    Err(OAuthError(code.into()))
}

pub struct Tokens {
    pub access_token: String,
    pub refresh_token: String,
    /// Epoch milliseconds.
    pub expires_at: i64,
}

#[derive(Debug)]
pub struct Identity {
    pub sub: String,
    pub email: String,
}

pub struct Client<'a> {
    pub id: &'a str,
    pub secret: Option<&'a str>,
}

/// From 32 random bytes: a PKCE verifier or an OAuth state.
pub fn token_from(bytes: &[u8; 32]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn pkce_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

pub fn authorization_url(endpoints: &Endpoints, client_id: &str, redirect_uri: &str, state: &str, challenge: &str) -> String {
    let mut url = Url::parse(endpoints.auth).expect("a constant URL");
    url.query_pairs_mut().extend_pairs([
        ("client_id", client_id),
        ("redirect_uri", redirect_uri),
        ("response_type", "code"),
        ("scope", SCOPES),
        ("state", state),
        ("code_challenge", challenge),
        ("code_challenge_method", "S256"),
        ("access_type", "offline"),
        // select_account: always show the chooser, so another Gmail account can be added.
        // consent: forces a refresh token on every consent, including reconnects.
        ("prompt", "select_account consent"),
    ]);
    url.into()
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: i64,
    refresh_token: Option<String>,
    id_token: Option<String>,
}

#[derive(Deserialize)]
struct Claims {
    iss: String,
    aud: String,
    exp: i64,
    sub: String,
    email: String,
}

#[derive(Deserialize)]
struct Failure {
    error: String,
}

async fn post_form(http: &impl Http, url: &str, form: &[(&str, &str)]) -> Result<Vec<u8>, OAuthError> {
    let body = Serializer::new(String::new()).extend_pairs(form).finish();
    let headers = vec![("content-type", "application/x-www-form-urlencoded".to_string())];
    let request = Request {
        method: Method::Post,
        url: url.into(),
        headers,
        body: Some(body.into_bytes()),
    };
    let res = http.send(request).await.or_else(|_| err("network"))?;
    if res.ok() {
        return Ok(res.body);
    }
    let code = res
        .json::<Failure>()
        .map(|f| f.error)
        .filter(|c| c.len() <= 64 && c.bytes().all(|b| b.is_ascii_lowercase() || b == b'_'));
    Err(OAuthError(code.unwrap_or_else(|| format!("http_{}", res.status))))
}

fn parse<T: DeserializeOwned>(body: &[u8]) -> Result<T, OAuthError> {
    serde_json::from_slice(body).or_else(|_| err("bad_token_response"))
}

/// An ID token received directly from Google's token endpoint over TLS: OpenID Connect Core 3.1.3.7 lets that case
/// skip the signature check, but issuer, audience and expiry are still checked.
pub fn id_token_claims(id_token: &str, client_id: &str, now_ms: i64) -> Result<Identity, OAuthError> {
    let claims = id_token
        .split('.')
        .nth(1)
        .and_then(|part| URL_SAFE_NO_PAD.decode(part.trim_end_matches('=')).ok())
        .and_then(|bytes| serde_json::from_slice::<Claims>(&bytes).ok());
    match claims {
        Some(c)
            if ["https://accounts.google.com", "accounts.google.com"].contains(&c.iss.as_str())
                && c.aud == client_id
                && c.exp.saturating_mul(1000) > now_ms
                && !c.sub.is_empty()
                && c.email.len() >= 3 =>
        {
            Ok(Identity { sub: c.sub, email: c.email })
        }
        _ => err("bad_id_token"),
    }
}

fn expiry(expires_in: i64, now_ms: i64) -> i64 {
    now_ms.saturating_add(expires_in.saturating_mul(1000))
}

pub async fn exchange_code(
    http: &impl Http,
    endpoints: &Endpoints,
    client: &Client<'_>,
    code: &str,
    verifier: &str,
    redirect_uri: &str,
    now_ms: i64,
) -> Result<(Tokens, Identity), OAuthError> {
    let mut form = vec![
        ("grant_type", "authorization_code"),
        ("client_id", client.id),
        ("code", code),
        ("code_verifier", verifier),
        ("redirect_uri", redirect_uri),
    ];
    form.extend(client.secret.map(|s| ("client_secret", s)));
    let t: TokenResponse = parse(&post_form(http, endpoints.token, &form).await?)?;
    let Some(refresh_token) = t.refresh_token.filter(|r| !r.is_empty()) else {
        return err("no_refresh_token");
    };
    let identity = id_token_claims(t.id_token.as_deref().unwrap_or(""), client.id, now_ms)?;
    Ok((
        Tokens {
            access_token: t.access_token,
            refresh_token,
            expires_at: expiry(t.expires_in, now_ms),
        },
        identity,
    ))
}

pub async fn refresh(http: &impl Http, endpoints: &Endpoints, client: &Client<'_>, refresh_token: &str, now_ms: i64) -> Result<Tokens, OAuthError> {
    let mut form = vec![("grant_type", "refresh_token"), ("client_id", client.id), ("refresh_token", refresh_token)];
    form.extend(client.secret.map(|s| ("client_secret", s)));
    let t: TokenResponse = parse(&post_form(http, endpoints.token, &form).await?)?;
    if t.access_token.is_empty() || t.expires_in <= 0 {
        return err("bad_token_response");
    }
    Ok(Tokens {
        access_token: t.access_token,
        // Google may rotate the refresh token; keep the old one if it does not.
        refresh_token: t.refresh_token.unwrap_or_else(|| refresh_token.into()),
        expires_at: expiry(t.expires_in, now_ms),
    })
}
