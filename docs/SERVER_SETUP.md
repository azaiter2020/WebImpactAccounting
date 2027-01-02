# Setting up a server

For the person who installs and looks after Impact Accounting System on a server. Everything runs in Docker, from
`docker/docker-compose.yml`. Run the commands from the project folder.

You need: a Linux server with Docker and Node.js 22, a domain name that points to it with ports 80 and 443
open, a mailbox that can send (SMTP), and a second disk or network folder for the backups.

In the commands below, `dc` stands for `docker compose -f docker/docker-compose.yml`:

```bash
alias dc='docker compose -f docker/docker-compose.yml'
```

## First start

1. **Settings.** Copy the example and fill it in. The database password goes in two places.

   ```bash
   cp docker/.env.example docker/.env && chmod 600 docker/.env
   mkdir -p .secrets && nano docker/.env
   grep '^DB_PASSWORD=' docker/.env | cut -d= -f2- | tr -d '\n' > .secrets/db_password.txt
   openssl rand -hex 32 > .secrets/pgadmin_password.txt
   ```

   Keep a copy of `docker/.env` somewhere safe, **apart from the backups**. Without its `ENCRYPTION_KEK`,
   people who sign in with an authenticator app cannot do so after a restore.

2. **Database.**

   ```bash
   dc up -d postgres redis
   npm ci && npm run build:packages
   DATABASE_URL=postgresql://impact_erp:<DB_PASSWORD>@localhost:5432/impact_erp npm run db:migrate:up
   dc exec -T postgres psql -U impact_erp -d impact_erp -v api_password=<API_DB_PASSWORD> < scripts/create-api-db-role.sql
   ```

3. **Everything else.**

   ```bash
   dc up -d --build api app worker proxy backup monitor
   ```

4. **Check it.**

   ```bash
   dc ps                                                        # all running
   dc exec monitor node --use-system-ca apps/api/dist/monitor.js --test   # ALERT_EMAIL gets a test email
   dc logs backup                                               # "backup impact-erp-... made"
   ```

   Then restart the server once and check that `dc ps` shows everything running again. Docker itself must
   start with the server: `sudo systemctl enable docker`.

5. **The first person.** Nobody can sign in yet. Make the platform operator, who adds companies; it asks
   for a password (at least 12 characters):

   ```bash
   DATABASE_URL=postgresql://impact_erp:<DB_PASSWORD>@localhost:5432/impact_erp npm run operator:create -- --email <email> --first <name> --last <name>
   ```

   Sign in at the site with that email. Under **Tenants**, add the company and invite its first administrator.
   They get an email to choose a password, sign in, and add the first legal entity.
   [PILOT_SETUP.md](pilot/PILOT_SETUP.md) has a workbook for the company's data and the order to load it in.

   The operator sees no company's books, so use a separate email for anyone who will also work in one. If an
   operator forgets their password, run the same command with their email to set a new one.

## Alerts

The monitor checks every minute that the API, web app, worker and front proxy answer, that the last backup
is less than 26 hours old, and that at least 10% of the disk is free. `ALERT_EMAIL` gets an email when
something has been wrong for three minutes, once a day while it lasts, and when it is over.

It cannot tell you that the server itself is off or has lost its connection. For that, make a check at an
outside heartbeat service (one that expects a request every minute) and put its address in `HEARTBEAT_URL`.
The monitor stops calling it while something is wrong, so the service also covers a failing mailbox.

## Backups

Every night at `BACKUP_TIME` the database and the attached files are copied to a new folder in `BACKUP_DIR`,
and read back to check them. If the server was off at that time, the backup is made when it starts. Folders
older than `BACKUP_KEEP_DAYS` are removed after a new backup succeeds.

- Up to a day of work can be lost: what was entered since the last backup.
- The backups are not encrypted, and hold all the company's data. Limit who can open `BACKUP_DIR`.
- Keep a copy outside the building too.
- If attached files are kept in an S3 bucket, they are not in the backup: turn on versioning in the bucket.
- One backup now, for example before an update: `dc exec backup sh /backup.sh now`

## Restoring

Try this on a spare machine before you need it. A restore only goes into an empty database and an empty
attachments folder; it never overwrites.

1. On the new server do step 1 of the first start, with **the old server's `docker/.env`**. Do not run the migrations.
2. ```bash
   dc up -d postgres redis
   dc run --rm restore                      # lists the backups in BACKUP_DIR
   dc run --rm restore impact-erp-<date>-<time>
   dc exec -T postgres psql -U impact_erp -d impact_erp -v api_password=<API_DB_PASSWORD> < scripts/create-api-db-role.sql
   ```
3. Start the rest (step 3 of the first start). If the program is newer than the backup, run the migrations
   first (the `db:migrate:up` line of step 2).

## A practice server on your own computer

To try the system, train people or rehearse the steps above without a server, run the same containers on
your own computer with Docker Desktop. `docker/docker-compose.practice.yml` changes only what has to differ:

- It has its own database, separate from the development one, and can run next to the development app.
- People open `http://practice.localhost:8088`, which works only on that computer.
- No email leaves the computer. Read them all, invitations included, at `http://localhost:8089`.

Use made-up data: it is for practice, and its backups are on the same disk.

1. Make a settings file outside the project folder with `DB_PASSWORD`, `API_DB_PASSWORD`, `JWT_SECRET` and
   `ENCRYPTION_KEK` (each from `openssl rand -hex 32`), and `BACKUP_DIR` (a folder on your computer, as a full path).
2. In the commands of the first start, let `dc` stand for this instead, and use port **5542** in place of
   5432 in `DATABASE_URL`:

   ```bash
   alias dc='docker compose -f docker/docker-compose.yml -f docker/docker-compose.practice.yml --env-file <settings file>'
   ```

   There is no `.secrets` folder to make. Start everything with `dc up -d --build`.
3. Make the operator and add a company as in step 5 of the first start.

`dc stop` stops it and `dc start` starts it again; the data stays. `dc down -v` removes it with all its data.
