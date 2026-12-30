# Dedicated Linux VPS Venue (`--venue`) Operator Checklist

- **Service Management (`systemd`):** Run the venue process in `--venue` mode under a dedicated non-root `systemd` unit (e.g. `hnmo-venue.service`) with `Restart=on-failure`.
- **Isolated PostgreSQL 16:** Provision a dedicated PG16 database instance for ephemeral arena match state; never connect a venue to any origin host database.
- **Network Hardening:** Front the venue with Cloudflare DNS + strict `ufw` firewall rules or a `cloudflared` tunnel, keeping `--venue` ports strictly below the Windows ephemeral range (`< 49152`).
- **Hub Ed25519 Public Key ONLY:** Deploy **only** the Hub Ed25519 public key to verify signed manifests, stat caps, and character passports. Never place Hub, B1, B2, or HVR private signing keys on a venue VPS.
