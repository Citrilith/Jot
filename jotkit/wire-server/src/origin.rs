/// Validate one HTTPS origin with a canonical host and optional port.
pub fn origin_valid(origin: &str) -> bool {
    parse(origin).is_some()
}

pub(crate) fn parse(origin: &str) -> Option<axum::http::uri::Authority> {
    let raw = origin.strip_prefix("https://")?;
    let authority = raw.parse::<axum::http::uri::Authority>().ok()?;
    let host = authority.host();
    let canonical = match authority.port_u16() {
        Some(0) => return None,
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    };
    (raw == canonical && valid_host(host)).then_some(authority)
}

fn valid_host(host: &str) -> bool {
    if host.is_empty() || host.len() > 253 {
        return false;
    }
    if let Ok(ip) = host.parse::<std::net::Ipv4Addr>() {
        return ip.to_string() == host;
    }
    if let Some(v6) = host.strip_prefix('[').and_then(|s| s.strip_suffix(']')) {
        return v6
            .parse::<std::net::Ipv6Addr>()
            .is_ok_and(|ip| ip.to_string() == v6);
    }
    let last = host.rsplit('.').next().unwrap_or_default();
    !last.bytes().all(|b| b.is_ascii_digit())
        && !last
            .strip_prefix("0x")
            .is_some_and(|s| s.bytes().all(|b| b.is_ascii_hexdigit()))
        && host.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
}
