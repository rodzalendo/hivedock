# Coming from Dockge?

You can run HiveDock next to Dockge on the same stacks folder. There's nothing to import or convert, and going back means removing one container.

## Try it alongside

Both use port 5001 by default, so give HiveDock another one:

```yaml
services:
  hivedock:
    image: ghcr.io/rodzalendo/hivedock:latest
    container_name: hivedock
    restart: unless-stopped
    ports:
      - "5002:5001"
    environment:
      - STACKS_DIR=/opt/stacks
      - DATA_DIR=/app/data
      - PUBLIC_HOST=192.168.1.50:5002   # the address you open HiveDock at
    volumes:
      - /var/run/docker.sock:/var/run/docker.sock
      - ./data:/app/data
      - /opt/stacks:/opt/stacks         # your Dockge stacks folder, same path on both sides
```

1. Put it in a folder outside your stacks, such as `/opt/hivedock`, and run `docker compose up -d`.
2. Get the setup token: `docker logs hivedock 2>&1 | grep setup_token`
3. Open `http://<your-server>:5002`, paste the token, and create an account.

If Dockge uses a folder other than `/opt/stacks`, change it in all three places.

## Good to know

- **Looking is safe.** HiveDock changes a file or container only when you click something.
- **You may see "Drift" on some stacks.** The two tools can ship different versions of Docker Compose, which sometimes describe the same service differently. Deploying the stack once from HiveDock clears it, and may recreate the containers.
- **`global.env` isn't read.** If you use Dockge's shared `global.env`, copy the values a stack needs into that stack's own `.env` before deploying it from HiveDock.
- **Don't deploy the same stack from both at once.** They don't know about each other.
- **Remote Dockge agents don't carry over.** Set up a [HiveDock agent](MULTIHOST.md) on those machines instead.

## Switch or go back

- **To switch:** stop Dockge. Your stacks keep running.
- **To go back:** run `docker compose down` in the HiveDock folder. Your files and stacks stay as they are, including any edits or updates you made.
