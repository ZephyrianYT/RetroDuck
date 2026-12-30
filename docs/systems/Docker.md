# 🦆 RetroDuck for Docker: step by step

This folder is RetroDuck as a **container**, for a **NAS (Unraid, TrueNAS, Synology), a home server or a VPS**. It
has only what the image needs: the server, the web pages, the Dockerfile and `docker-compose.yml`. No desktop
launchers, no emulator folders: a Docker RetroDuck serves the **browser consoles** (NES to PS1, GBA, N64…) and lobbies.
Native emulators (PS2, Switch…) need a desktop RetroDuck on a PC.

> Not yet built on a real Docker host by us; the compose file follows the standard layout. Reports welcome.

---

## 1. Install

1. Copy this folder to the server, for example `/mnt/user/appdata/retroduck` (Unraid) or `~/retroduck`.
2. Start it:

   ```sh
   sh docker-start.sh
   ```

   The first time it makes `.env` with a random owner password and shows it to you.
3. Games: put them in `roms`, or set `ROMS_PATH=/mnt/user/roms` in `.env` and run `sh docker-start.sh` again.
4. Open `http://<server>:8080`, make your account, **Export account**, and keep the file safe: it *is* your account (and carries your Flock List).

**All settings are in `.env`**; you never edit `docker-compose.yml`. The ones for Docker:

| Setting | Empty means |
| --- | --- |
| `ROMS_PATH` | `./roms` (always read-only) |
| `DATA_PATH` | a Docker volume named `retroduck-data`; or give a folder that user 1000 can write to |
| `HUB_PORT` | `8080` |
| `MEM_LIMIT` | `2g` |

**Internet**: set `TUNNEL_TOKEN`, `PUBLIC_URL`, `TRUST_PROXY=1` and an `ACCESS_PASSWORD` in `.env`, then run
`sh docker-start.sh --tunnel` (your own Cloudflare named tunnel).

**Unraid br0, or any other change of your own**: put it in `docker-compose.override.yml` next to the compose file.
Docker adds it by itself, and updates never replace it. For example, its own address on your network (needed for the
🦆 MommaDock board):

```yaml
services:
  retro-hub:
    ports: !reset []
    networks:
      br0:
        ipv4_address: 192.168.1.50
networks:
  br0:
    external: true
```

**Safe by default**: the container runs as a normal user, its system is read-only, it has no admin rights, and it only
sees your games (read-only) and its own data.

## 2. Games and covers

Your ROM share is mounted read-only; RetroDuck never writes to it. Folder per console (`snes`, `gba`, `psx`…).
BIOS: a `bios` folder in the ROM share (see `roms/bios/README.txt` in the desktop folders).

## 3. Play with friends, Pond and MommaDock

- Lobbies, invite links, Ghost / Race / Co-op with browser consoles: same as every RetroDuck.
- **🌊 Pond**: ☰ Menu > Pond, pick up to 60 browser games for an event; guests scan a QR and play on their own phone.
- **MommaDock** (the Pond / Tether server) is its own download (the `MommaDock` folder) with its own compose
  file. It is separate on purpose: a dock holds no ROMs, BIOS or covers.

## 4. Streaming with OBS

The overlay works from a Docker hub too, but the owner-only parts (overlay setup, emulators) must be opened from the
server itself or with the owner key. Guide: `docs/OBS-STREAMING.md`.

## 5. Updating (Docker)

Docker **doesn't update itself** (containers shouldn't rewrite their own files). To update:

1. Download **`RetroDuck<release>_Docker.zip`** from the GitHub releases (check its SHA-256 there).
2. Replace this folder's files with the new ones. Your `.env`, `docker-compose.override.yml` and `cache` folder aren't in
   the zip, so they stay.
3. Rebuild and restart:

   ```sh
   sh docker-start.sh
   ```

**Coming from 0.6.0 or older?** Your data was in `./cache`. `docker-start.sh` finds it and keeps using it (it adds
`DATA_PATH=./cache` to `.env`). If you had changed the folders or the port in `docker-compose.yml`, write them in `.env`
as `ROMS_PATH`, `DATA_PATH` and `HUB_PORT` before you start it.

The desktop updater never installs the Docker package, and the Docker package never touches desktop installs.

## 6. Stopping and removing

`docker compose down` stops it (your data stays). Remove everything, **your data too**: `docker compose down -v`, then
delete the folder.

## 7. Trouble?

| Problem | Try this |
| --- | --- |
| Library empty | Check `ROMS_PATH` in `.env` and that the folders are named per console. |
| "Could not save" / "EACCES" in the logs | Your `DATA_PATH` folder isn't writable: `chown -R 1000:1000 <folder>`. |
| Is it healthy? | `docker compose ps` shows **healthy** once it answers. |
| No lobbies from other ducks on the board | Docker Desktop (Windows / Mac) can't hear LAN multicast; use a Linux host with br0 or host networking. |
| Logs | `docker compose logs -f` |
| Anything else | `README.md`, `README-ADVANCED.md` (Docker and NAS, Known limits). |
