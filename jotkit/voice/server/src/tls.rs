//! LAN microphone traffic requires TLS. The demo can use plain loopback
//! WebSockets. Never ask users to add a test CA to the system trust store.
use axum::serve::Listener;
use rustls::{
    pki_types::{pem::PemObject, CertificateDer, PrivateKeyDer},
    ServerConfig,
};
use std::{io, net::SocketAddr, path::Path, time::Duration};
use tokio::{
    net::{TcpListener, TcpStream},
    time::timeout,
};
use tokio_rustls::{server::TlsStream, TlsAcceptor};

pub struct Secure {
    listener: TcpListener,
    acceptor: TlsAcceptor,
}

impl Secure {
    pub fn new(listener: TcpListener, dir: &Path) -> io::Result<Self> {
        let bad = |_| io::Error::new(io::ErrorKind::InvalidData, "Check the local TLS files.");
        let certs = CertificateDer::pem_file_iter(dir.join("server.pem"))
            .map_err(bad)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(bad)?;
        let key = PrivateKeyDer::from_pem_file(dir.join("server.key")).map_err(bad)?;
        let config = ServerConfig::builder()
            .with_no_client_auth()
            .with_single_cert(certs, key)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "Mismatched TLS files."))?;
        Ok(Self {
            listener,
            acceptor: TlsAcceptor::from(std::sync::Arc::new(config)),
        })
    }
}

impl Listener for Secure {
    type Io = TlsStream<TcpStream>;
    type Addr = SocketAddr;

    async fn accept(&mut self) -> (Self::Io, Self::Addr) {
        loop {
            let (client, addr) = Listener::accept(&mut self.listener).await;
            if let Ok(Ok(stream)) =
                timeout(Duration::from_secs(3), self.acceptor.accept(client)).await
            {
                return (stream, addr);
            }
        }
    }

    fn local_addr(&self) -> io::Result<Self::Addr> {
        self.listener.local_addr()
    }
}
