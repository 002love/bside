//! Whose request it is, and how many slots one address may register.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use axum::http::{HeaderMap, HeaderName};

const WINDOW: Duration = Duration::from_secs(60 * 60);
const REGISTRATIONS_PER_WINDOW: usize = 3;
/// Bounds the memory a flood from many addresses can take.
const MAX_TRACKED: usize = 20_000;

/// Finds the visitor's address.
///
/// Behind a proxy every connection comes from the proxy, which names the visitor in a header. The
/// header is only read when the operator configured it: anyone could send one otherwise and get a
/// fresh allowance with every request.
#[derive(Debug, Clone, Default)]
pub struct ClientIp {
    pub trusted_header: Option<HeaderName>,
}

impl ClientIp {
    pub fn of(&self, peer: IpAddr, headers: &HeaderMap) -> IpAddr {
        self.trusted_header
            .as_ref()
            // A visitor can put entries in front; the nearest proxy adds the last one.
            .and_then(|name| headers.get_all(name).iter().next_back())
            .and_then(|value| value.to_str().ok()?.rsplit(',').next()?.trim().parse().ok())
            .unwrap_or(peer)
    }
}

/// What counts as one visitor. Providers hand out whole IPv6 `/64` networks.
fn network(ip: IpAddr) -> IpAddr {
    match ip.to_canonical() {
        IpAddr::V6(v6) => Ipv6Addr::from_bits(v6.to_bits() & !u128::from(u64::MAX)).into(),
        v4 => v4,
    }
}

#[derive(Default)]
pub struct RegistrationLimiter {
    recent: Mutex<HashMap<IpAddr, Vec<Instant>>>,
}

impl RegistrationLimiter {
    /// Counts a registration, or says how long to wait before the next one.
    pub fn register(&self, ip: IpAddr, now: Instant) -> Result<(), Duration> {
        let fresh = |at: &Instant| now.duration_since(*at) < WINDOW;
        let mut recent = self.recent.lock().unwrap();
        if recent.len() >= MAX_TRACKED {
            recent.retain(|_, times| times.iter().any(fresh));
            if recent.len() >= MAX_TRACKED {
                return Err(WINDOW);
            }
        }
        let times = recent.entry(network(ip)).or_default();
        times.retain(fresh);
        if times.len() >= REGISTRATIONS_PER_WINDOW {
            return Err(WINDOW - now.duration_since(times[0]));
        }
        times.push(now);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(text: &str) -> IpAddr {
        text.parse().unwrap()
    }

    #[test]
    fn a_forwarded_address_counts_only_when_configured() {
        let mut headers = HeaderMap::new();
        headers.insert("cf-connecting-ip", "203.0.113.9".parse().unwrap());
        headers.append("x-forwarded-for", "1.1.1.1, 2.2.2.2".parse().unwrap());
        headers.append("x-forwarded-for", "3.3.3.3, 203.0.113.9".parse().unwrap());
        let peer = ip("127.0.0.1");

        assert_eq!(ClientIp::default().of(peer, &headers), peer);
        for name in ["cf-connecting-ip", "x-forwarded-for"] {
            let behind_proxy = ClientIp {
                trusted_header: Some(HeaderName::from_static(name)),
            };
            assert_eq!(behind_proxy.of(peer, &headers), ip("203.0.113.9"), "{name}");
            assert_eq!(behind_proxy.of(peer, &HeaderMap::new()), peer);
        }
    }

    #[test]
    fn registrations_are_limited_per_network_and_hour() {
        let limiter = RegistrationLimiter::default();
        let start = Instant::now();
        for _ in 0..REGISTRATIONS_PER_WINDOW {
            assert!(limiter.register(ip("203.0.113.9"), start).is_ok());
            assert!(limiter.register(ip("2001:db8:1:2::1"), start).is_ok());
        }
        let later = start + Duration::from_secs(60);
        assert_eq!(
            limiter.register(ip("203.0.113.9"), later),
            Err(WINDOW - Duration::from_secs(60))
        );
        // The same visitor in other clothes.
        assert!(limiter.register(ip("::ffff:203.0.113.9"), later).is_err());
        assert!(limiter.register(ip("2001:db8:1:2:ffff::9"), later).is_err());
        // Somebody else.
        assert!(limiter.register(ip("203.0.113.10"), later).is_ok());
        assert!(limiter.register(ip("2001:db8:1:3::1"), later).is_ok());

        assert!(limiter.register(ip("203.0.113.9"), start + WINDOW).is_ok());
    }
}
