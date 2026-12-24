# EscapeAll Notifier

Web app for browsing escape rooms in Greece and getting an email when new time slots open up.

**Live:** https://escapenotifier.laravel.cloud

![Home page](docs/images/home.png)

## Features
- Browse and search rooms and companies, with filters for location and category
- See each room's details and available slots, and refresh them on demand
- Save favourite rooms
- Set reminders, and get an email when new slots appear

## How it works
Room data comes from EscapeAll. Scheduled GitHub Actions scrape it with Node.js and Playwright, then send it to the Laravel app through webhooks protected by a shared secret.

| Workflow | Schedule |
|---|---|
| Check rooms with reminders and email users | Every 20 minutes (GitHub often runs it later) |
| Sync availability | Every 6 hours, a quarter of the rooms each time |
| Sync companies and areas | Daily |
| Refresh one room | When a user asks for it |

## Built with
Laravel 12, PHP, MySQL, Blade, Tailwind CSS, Node.js, Playwright, GitHub Actions, Docker. Hosted on Laravel Cloud.

## Run locally
```bash
docker compose up --build
```
Open http://localhost:8000. The first start creates `.env`, runs the migrations and adds the categories. The database has no rooms until you sync them:

```bash
docker compose exec app php artisan ea:sync-companies-areas
docker compose exec app php artisan rooms:sync-fast
docker compose exec app php artisan availability:sync-fast
```

Run the tests with `php artisan test`. They use SQLite, so MySQL is not needed.

To run the workflows on your own copy, set the `WEBHOOK_URL` and `WEBHOOK_SECRET` repository secrets. On-demand refresh also needs `GITHUB_TOKEN` and `GITHUB_REPO` in `.env`.

---
[George Oikonomou](https://github.com/George-oikonomou). Not affiliated with EscapeAll.
