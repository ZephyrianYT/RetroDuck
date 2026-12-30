# 🌊 SeaDuck (optional regional bounce relay)

SeaDuck is a plain UDP TURN relay (coturn) that RetroDuck uses **only when it is faster**.
It is an add-on to a MommaDock (its own folder, `MommaDock`, next to RetroDuck): it holds no accounts, no lobbies and no games.

## How it works
1. A Tether link (host -> MommaDock, or MommaDock -> a guest) connects **directly** first.
2. After 4 seconds the browser measures that link's round trip. Under 120 ms: done, SeaDuck is never used.
3. Slower, or it never connected (blocked NAT): the browser asks MommaDock for SeaDuck credentials. MommaDock only
   answers a verified host or a guest with a ticket for a live lobby, at most once per 20 s. Credentials expire after 10 minutes.
4. The browser checks which SeaDuck answers fastest, moves the link onto it (an ICE restart; the stream keeps playing),
   and measures again. It stays on SeaDuck only if the round trip is at least 15% shorter. Otherwise it goes back to direct.
5. While on SeaDuck, fresh credentials are swapped in before the old ones expire.

UDP only: no TCP or TLS listeners, no TCP relays. SeaDuck refuses to relay into private networks (10/8, 192.168/16, ...).

## Set up
On each SeaDuck VPS (Linux with Docker):
```
openssl rand -base64 32          # one shared secret for all your SeaDucks and the MommaDock
SEADUCK_SECRET=... SEADUCK_PUBLIC_IP=203.0.113.7 docker compose up -d
```
- Pin `coturn/coturn` to an exact tag in `docker-compose.yml` (the official image on Docker Hub; check its digest).
- Firewall: allow `3478/udp` and `49160-49360/udp` only.
- The secret is on coturn's command line, so anyone with a shell on that VPS can read it. Use a VPS only you control.

On the MommaDock:
```
SEADUCK_NODES=au=turn:au.sea.example.com:3478,us=turn:us.sea.example.com:3478
SEADUCK_SECRET=<the same secret, at least 16 characters>
```
Lobbies without a MommaDock never use SeaDuck (nothing mints credentials). The hub's own `TURN_URL` setting is separate and still works for direct streams.
