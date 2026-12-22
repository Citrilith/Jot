//! HTTPS is selected before binding. No plain HTTP or demo fallback.
use axum::{extract::ConnectInfo, Router};
use hyper::server::conn::http1;
use hyper_util::{
    rt::{TokioIo, TokioTimer},
    service::TowerToHyperService,
};
use std::{
    io::{self, BufReader},
    net::SocketAddr,
    path::Path,
    sync::Arc,
    time::Duration,
};
use tokio::{net::TcpListener, sync::Semaphore, time::timeout};
use tokio_rustls::{
    rustls::{
        self,
        pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer},
        ServerConfig,
    },
    TlsAcceptor,
};

pub fn authority(origin: &str, port: u16) -> io::Result<String> {
    let bad = || {
        io::Error::new(io::ErrorKind::InvalidInput, "Use an HTTPS origin with a host and matching nonzero port. Omit credentials, paths, fragments and queries.")
    };
    let host = crate::origin::parse(origin).ok_or_else(bad)?;
    if host.port_u16().unwrap_or(443) != port {
        return Err(bad());
    }
    Ok(if port == 443 {
        host.host().to_owned()
    } else {
        host.to_string()
    })
}

pub fn load(cert: &Path, key: &Path, site: &Path) -> io::Result<TlsAcceptor> {
    let bad = |_| {
        io::Error::new(
            io::ErrorKind::InvalidInput,
            "Invalid PEM certificate or private key.",
        )
    };
    let certs = CertificateDer::pem_file_iter(cert)
        .map_err(bad)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(bad)?;
    let key = PrivateKeyDer::from_pem_reader(BufReader::new(crate::auth::private_file(key, site)?))
        .map_err(bad)?;
    let config =
        ServerConfig::builder_with_provider(Arc::new(rustls::crypto::ring::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(io::Error::other)?
            .with_no_client_auth()
            .with_single_cert(certs, key)
            .map_err(|_| {
                io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "Invalid or mismatched TLS files.",
                )
            })?;
    Ok(TlsAcceptor::from(Arc::new(config)))
}

pub async fn serve(listener: TcpListener, tls: TlsAcceptor, app: Router) -> io::Result<()> {
    // Bound simultaneous sockets and TLS handshakes. A slow handshake must
    // not block other clients, and password work has a separate limit.
    let clients = Arc::new(Semaphore::new(128));
    loop {
        let permit = clients
            .clone()
            .acquire_owned()
            .await
            .map_err(io::Error::other)?;
        let (stream, peer): (_, SocketAddr) = match listener.accept().await {
            Ok(pair) => pair,
            Err(_) => {
                tokio::time::sleep(Duration::from_millis(100)).await;
                continue;
            }
        };
        let tls = tls.clone();
        let app = app.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let Ok(Ok(stream)) = timeout(Duration::from_secs(5), tls.accept(stream)).await else {
                return;
            };
            let service = TowerToHyperService::new(app.layer(axum::Extension(ConnectInfo(peer))));
            let mut builder = http1::Builder::new();
            builder
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(15));
            let connection = builder.serve_connection(TokioIo::new(stream), service);
            let _ = timeout(Duration::from_secs(300), connection).await;
        });
    }
}

#[test]
fn https_origin_matches_the_canonical_browser_authority_and_port() {
    for host in ["127.0.0.1", "192.168.0.25", "[::1]", "studio.test"] {
        let url = format!("https://{host}:4400");
        assert_eq!(authority(&url, 4400).unwrap(), format!("{host}:4400"));
        assert!(authority(&url, 4401).is_err());
        assert_eq!(
            authority(&format!("https://{host}:443"), 443).unwrap(),
            host
        );
    }
    for origin in [
        "http://studio.test:4400",
        "https://studio.test",
        "https://studio.test:4400/",
        "https://studio.test:4400?api",
        "https://studio.test:4400#fragment",
        "https://user@studio.test:4400",
        "https://bad_host:4400",
        "https://0177.0.0.1:4400",
        "https://127.00.0.1:4400",
        "https://127.1:4400",
        "https://0x7f000001:4400",
        "https://2130706433:4400",
        "https://site.42:4400",
        "https://[0:0:0:0:0:0:0:1]:4400",
        "https://site.test:04400",
        "https://site.test.:4400",
        "https://host,other:4400",
        "https://Site.test:4400",
        "https://-site.test:4400",
        "https://bad..test:4400",
        "https://:4400",
    ] {
        assert!(authority(origin, 4400).is_err(), "{origin}");
    }
    assert!(authority("https://127.0.0.1:0", 0).is_err());
}
