//! The real HTTP client, against a local server: redirects are never followed; every Set-Cookie is read.
use harbor_core::http::{Http, Method, Request};
use harbor_desktop::http::Client;
use std::io::{Read, Write};
use std::net::TcpListener;
use std::sync::mpsc;

/// Serves one canned response per connection and reports each request it saw.
fn server(response: String) -> (String, mpsc::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
    let response = response.replace("{origin}", &url);
    let (seen, requests) = mpsc::channel();
    std::thread::spawn(move || {
        for socket in listener.incoming() {
            let mut socket = socket.unwrap();
            let mut buffer = [0u8; 4096];
            let n = socket.read(&mut buffer).unwrap();
            seen.send(String::from_utf8_lossy(&buffer[..n]).into_owned()).unwrap();
            socket.write_all(response.as_bytes()).unwrap();
        }
    });
    (url, requests)
}

#[tokio::test]
async fn a_307_is_the_answer_and_is_not_followed() {
    let (url, requests) = server("HTTP/1.1 307 Temporary Redirect\r\nlocation: {origin}/stolen\r\ncontent-length: 0\r\nconnection: close\r\n\r\n".into());
    let headers = vec![("authorization", "Bearer secret".to_string())];
    let response = Client::new()
        .unwrap()
        .send(Request {
            method: Method::Post,
            url: format!("{url}/login"),
            headers,
            body: Some(b"password".to_vec()),
        })
        .await
        .unwrap();
    assert_eq!(response.status, 307);
    assert!(requests.recv().unwrap().starts_with("POST /login "));
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert!(requests.try_recv().is_err(), "no second request");
}

#[tokio::test]
async fn every_set_cookie_header_is_read_and_an_empty_post_has_a_length() {
    let (url, requests) = server(
        "HTTP/1.1 200 OK\r\nset-cookie: oi_session=a; Path=/\r\nset-cookie: oi_csrf=b; Path=/\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}".into(),
    );
    let response = Client::new()
        .unwrap()
        .send(Request {
            method: Method::Post,
            url,
            headers: vec![],
            body: None,
        })
        .await
        .unwrap();
    assert_eq!(response.set_cookies, ["oi_session=a; Path=/", "oi_csrf=b; Path=/"]);
    assert_eq!(response.body, b"{}");
    assert!(requests.recv().unwrap().to_ascii_lowercase().contains("content-length: 0"));
}

#[tokio::test]
async fn an_unreachable_server_is_a_network_error() {
    let free = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let request = Request {
        method: Method::Get,
        url: format!("http://127.0.0.1:{free}"),
        headers: vec![],
        body: None,
    };
    assert!(Client::new().unwrap().send(request).await.is_err());
}

#[tokio::test]
async fn an_answer_over_the_size_limit_is_dropped() {
    let (url, _requests) = server(format!(
        "HTTP/1.1 200 OK\r\ncontent-length: 5000\r\nconnection: close\r\n\r\n{}",
        "x".repeat(5000)
    ));
    let request = || Request {
        method: Method::Get,
        url: url.clone(),
        headers: vec![],
        body: None,
    };
    let client = Client::new().unwrap();
    assert!(client.clone().with_limit(4999).send(request()).await.is_err());
    assert_eq!(client.with_limit(5000).send(request()).await.unwrap().body.len(), 5000);
}
