//! Google sign-in: PKCE, the authorization URL, the ID token checks and token errors.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use harbor_core::http::{Http, NetworkError, Request, Response};
use harbor_core::oauth::*;
use pollster::block_on;
use serde_json::json;
use std::sync::Mutex;

struct Fake(u16, serde_json::Value, Mutex<Vec<String>>);

impl Http for Fake {
    async fn send(&self, request: Request) -> Result<Response, NetworkError> {
        if self.0 == 0 {
            return Err(NetworkError);
        }
        self.2.lock().unwrap().push(String::from_utf8(request.body.unwrap()).unwrap());
        Ok(Response {
            status: self.0,
            set_cookies: vec![],
            body: self.1.to_string().into_bytes(),
        })
    }
}

fn fake(status: u16, body: serde_json::Value) -> Fake {
    Fake(status, body, Mutex::new(Vec::new()))
}

fn id_token(claims: serde_json::Value) -> String {
    format!("h.{}.s", URL_SAFE_NO_PAD.encode(claims.to_string()))
}

const CLIENT: Client = Client {
    id: "client-1",
    secret: Some("not-secret"),
};

#[test]
fn pkce_matches_rfc_7636() {
    assert_eq!(
        pkce_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
        "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
    );
    assert_eq!(token_from(&[0; 32]).len(), 43);
}

#[test]
fn the_authorization_url_carries_state_and_challenge() {
    let url = url::Url::parse(&authorization_url(&GOOGLE, "client-1", "http://127.0.0.1:1234", "st", "ch")).unwrap();
    let q: std::collections::HashMap<_, _> = url.query_pairs().into_owned().collect();
    assert_eq!(
        (q["state"].as_str(), q["code_challenge"].as_str(), q["code_challenge_method"].as_str()),
        ("st", "ch", "S256")
    );
    assert_eq!(q["scope"], SCOPES);
}

#[test]
fn the_id_token_must_be_for_this_client_from_google_and_current() {
    let good = json!({ "iss": "accounts.google.com", "aud": "client-1", "exp": 2000, "sub": "s", "email": "a@example.com" });
    assert_eq!(id_token_claims(&id_token(good.clone()), "client-1", 1_000_000).unwrap().email, "a@example.com");
    for (key, value) in [("iss", json!("evil")), ("aud", json!("other")), ("exp", json!(1)), ("sub", json!(""))] {
        let mut bad = good.clone();
        bad[key] = value;
        assert!(id_token_claims(&id_token(bad), "client-1", 1_000_000).is_err(), "{key}");
    }
    assert!(id_token_claims("nonsense", "client-1", 0).is_err());
}

#[test]
fn exchange_sends_the_verifier_and_requires_a_refresh_token() {
    let claims = json!({ "iss": "accounts.google.com", "aud": "client-1", "exp": 9_999_999_999i64, "sub": "s", "email": "a@example.com" });
    let ok = fake(
        200,
        json!({ "access_token": "a", "expires_in": 3600, "refresh_token": "r", "id_token": id_token(claims) }),
    );
    let (tokens, identity) = block_on(exchange_code(&ok, &GOOGLE, &CLIENT, "code", "ver", "http://127.0.0.1:1", 5)).unwrap();
    assert_eq!((tokens.refresh_token.as_str(), tokens.expires_at, identity.sub.as_str()), ("r", 3_600_005, "s"));
    assert!(ok.2.lock().unwrap()[0].contains("code_verifier=ver"));
    let none = fake(200, json!({ "access_token": "a", "expires_in": 3600 }));
    assert_eq!(
        block_on(exchange_code(&none, &GOOGLE, &CLIENT, "c", "v", "u", 0)).err(),
        Some(OAuthError("no_refresh_token".into()))
    );
}

#[test]
fn refresh_keeps_the_old_token_and_errors_are_short_codes() {
    let kept = block_on(refresh(
        &fake(200, json!({ "access_token": "b", "expires_in": 10 })),
        &GOOGLE,
        &CLIENT,
        "old",
        0,
    ))
    .unwrap();
    assert_eq!(kept.refresh_token, "old");
    let code = |f: Fake| block_on(refresh(&f, &GOOGLE, &CLIENT, "old", 0)).err().unwrap().0;
    assert_eq!(code(fake(400, json!({ "error": "invalid_grant" }))), "invalid_grant");
    assert_eq!(code(fake(400, json!({ "error": "<script>" }))), "http_400");
    assert_eq!(code(fake(0, json!(null))), "network");
}
