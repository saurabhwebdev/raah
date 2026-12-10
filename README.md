# Raah dev services

Local backing services for the Raah delivery module. Compose project name `raah`,
so every container, network and volume is prefixed `raah` and never collides with
other apps on this server. All ports listen on **127.0.0.1 only**.

| Service | Image | Host port | Notes |
|---|---|---|---|
| PostGIS | `postgis/postgis:16-3.4` | `127.0.0.1:5434` | db `raah`, user `raah`, volume `raah_pgdata` |
| OSRM | `ghcr.io/project-osrm/osrm-backend:v5.27.1` | `127.0.0.1:5001` | car profile, MLD, Geofabrik India western-zone |
| VROOM | `ghcr.io/vroom-project/vroom-docker:v1.14.0` | `127.0.0.1:3001` | uses OSRM at `osrm:5000` on the compose network |

Ports 5432, 5433 and 3000 are already used by other apps on this server, which is why
the ports above were chosen.

## Password

`.env` in this folder (chmod 600) holds `POSTGRES_PASSWORD`.
.env is a hidden file: use `ls -a` in the terminal, or Ctrl+H in the file manager / enable 'show hidden files' in VS Code or your SFTP client.

Connection string:

    postgresql://raah:<POSTGRES_PASSWORD>@127.0.0.1:5434/raah

## Start / stop

    cd /home/admin1/webtools/raah
    docker compose -p raah up -d      # start
    docker compose -p raah down       # stop (keeps data volume)
    docker compose -p raah ps         # status

Never use `down -v` unless you mean to delete the database.

Resource limits: PostGIS 2 CPU / 4 GB, OSRM 4 CPU / 12 GB, VROOM 2 CPU / 2 GB.

## Rebuilding OSRM data

    cd osrm-data
    curl -L -o western-zone-latest.osm.pbf https://download.geofabrik.de/asia/india/western-zone-latest.osm.pbf
    IMG=ghcr.io/project-osrm/osrm-backend:v5.27.1
    docker run --rm --cpus 4 -v "$PWD:/data" $IMG osrm-extract -p /opt/car.lua /data/western-zone-latest.osm.pbf
    docker run --rm --cpus 4 -v "$PWD:/data" $IMG osrm-partition /data/western-zone-latest.osrm
    docker run --rm --cpus 4 -v "$PWD:/data" $IMG osrm-customize /data/western-zone-latest.osrm
    cd .. && docker compose -p raah restart osrm

## Quick checks

    curl "http://127.0.0.1:5001/route/v1/driving/73.8567,18.5204;73.9143,18.5679?overview=false"
    curl -X POST http://127.0.0.1:3001 -H 'Content-Type: application/json' \
      -d '{"vehicles":[{"id":1,"start":[73.8567,18.5204]}],"jobs":[{"id":1,"location":[73.9143,18.5679]}]}'
