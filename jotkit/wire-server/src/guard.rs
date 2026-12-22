//! Restrict requests to one public origin, including clients without Origin.
use axum::{
    extract::Request,
    http::{header, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
};
use std::{io, net::SocketAddr, time::Duration};

#[derive(Clone)]
pub struct Policy {
    host: String,
    origin: String,
    https: bool,
}

impl Policy {
    /// Use only on a listener bound to this loopback socket address.
    pub fn demo(address: SocketAddr) -> io::Result<Self> {
        if !address.ip().is_loopback() || address.port() == 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "Demo requires a bound loopback address.",
            ));
        }
        Ok(Self {
            host: address.to_string(),
            origin: format!("http://{address}"),
            https: false,
        })
    }

    pub fn https(origin: &str, port: u16) -> io::Result<Self> {
        let host = crate::tls::authority(origin, port)?;
        Ok(Self {
            origin: format!("https://{host}"),
            host,
            https: true,
        })
    }

    pub fn origin(&self) -> &str {
        &self.origin
    }

    pub fn is_https(&self) -> bool {
        self.https
    }

    fn allows(&self, request: &Request) -> bool {
        let headers = request.headers();
        // A link from another page may navigate to the public welcome screen.
        // Do not grant that exception to fetches, APIs, assets, frames or POSTs.
        let welcome = request.method() == "GET"
            && request.uri().path() == "/"
            && headers
                .get("sec-fetch-mode")
                .is_some_and(|v| v == "navigate")
            && headers
                .get("sec-fetch-dest")
                .is_some_and(|v| v == "document");
        headers.get_all(header::HOST).iter().count() == 1
            && headers
                .get(header::HOST)
                .is_some_and(|v| v == self.host.as_str())
            && headers.get_all(header::ORIGIN).iter().count() <= 1
            && headers
                .get_all(header::ORIGIN)
                .iter()
                .all(|v| v == self.origin.as_str())
            && (welcome
                || !headers
                    .get("sec-fetch-site")
                    .is_some_and(|v| v == "cross-site"))
    }

    /// Use in Axum middleware so rejected and timed-out requests receive the
    /// same response protections. The application supplies its own 403 body.
    pub async fn run(&self, request: Request, next: Next, rejected: impl IntoResponse) -> Response {
        let mut response = if self.allows(&request) {
            match tokio::time::timeout(Duration::from_secs(15), next.run(request)).await {
                Ok(response) => response,
                Err(_) => StatusCode::REQUEST_TIMEOUT.into_response(),
            }
        } else {
            rejected.into_response()
        };
        if response.status() == StatusCode::TOO_MANY_REQUESTS {
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, "60".parse().unwrap());
        }
        let headers = response.headers_mut();
        if self.https {
            headers.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
            headers.insert(header::CONTENT_SECURITY_POLICY, "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; object-src 'none'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'".parse().unwrap());
        }
        headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
        headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
        headers.insert(header::X_FRAME_OPTIONS, "DENY".parse().unwrap());
        response
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;

    #[test]
    fn demo_is_loopback_only() {
        assert!(Policy::demo("192.168.0.12:2011".parse().unwrap()).is_err());
        assert!(Policy::demo("127.0.0.1:0".parse().unwrap()).is_err());
        let local = Policy::demo("127.0.0.1:2011".parse().unwrap()).unwrap();
        assert_eq!(local.origin(), "http://127.0.0.1:2011");
        assert!(!local.is_https());
    }

    #[test]
    fn native_clients_can_omit_origin_but_never_change_host() {
        let policy = Policy::https("https://wire.test:443", 443).unwrap();
        assert_eq!(policy.origin(), "https://wire.test");
        let request = || {
            Request::builder()
                .uri("/login")
                .method("POST")
                .header("host", "wire.test")
        };
        assert!(policy.allows(&request().body(Body::empty()).unwrap()));
        let browser = || request().header("origin", policy.origin());
        assert!(policy.allows(&browser().body(Body::empty()).unwrap()));
        for invalid in [
            request().header("origin", "null"),
            request().header("origin", "https://wire.test.bad"),
            request().header("origin", "http://wire.test"),
            request().header("sec-fetch-site", "cross-site"),
            browser().header("origin", policy.origin()),
            browser().header("host", "wire.test"),
            Request::builder().header("host", "wire.test:4000"),
        ] {
            assert!(!policy.allows(&invalid.body(Body::empty()).unwrap()));
        }
    }
}
