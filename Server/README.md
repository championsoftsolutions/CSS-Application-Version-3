# node-pg-api

Express REST API · PostgreSQL (raw `pg`) · JWT Authentication

---

## Project Structure

```
src/
├── app.js                  # Entry point
├── config/
│   └── db.js               # pg Pool — query() & getClient()
├── db/
│   └── init.js             # Creates tables (npm run db:init)
├── middleware/
│   ├── auth.js             # authenticate + authorize guards
│   └── errorHandler.js     # Central error handler
├── controllers/
│   ├── authController.js   # register / login / me
│   └── userController.js   # CRUD
└── routes/
    ├── auth.js
    └── users.js
```

---

## Quick Start

```bash
# 1. Install dependencies
npm install

# 2. Configure environment
cp .env.example .env
# → Edit .env with your DB credentials and a strong JWT_SECRET

# 3. Create tables
npm run db:init

# 4. Start dev server (auto-reload)
npm run dev
```

---

## API Endpoints

### Auth

| Method | Path               | Auth     | Description        |
|--------|--------------------|----------|--------------------|
| POST   | /api/auth/register | —        | Register new user  |
| POST   | /api/auth/login    | —        | Login, returns JWT |
| GET    | /api/auth/me       | Bearer   | Get own profile    |

**Register / Login body:**
```json
{ "name": "Alice", "email": "alice@example.com", "password": "secret" }
```

**Response:**
```json
{
  "token": "<jwt>",
  "user": { "id": 1, "name": "Alice", "email": "alice@example.com", "role": "user" }
}
```

### Users *(all require `Authorization: Bearer <token>`)*

| Method | Path           | Role    | Description     |
|--------|----------------|---------|-----------------|
| GET    | /api/users     | admin   | List all users  |
| GET    | /api/users/:id | any     | Get user by ID  |
| PUT    | /api/users/:id | self/admin | Update user  |
| DELETE | /api/users/:id | admin   | Delete user     |

---

## Adding a New Resource

1. Create `src/controllers/thingController.js` — write `query()` calls.
2. Create `src/routes/thing.js` — apply `authenticate` / `authorize` as needed.
3. Register in `src/app.js`: `app.use('/api/things', thingRoutes)`.
4. Add `CREATE TABLE things ...` to `src/db/init.js` and re-run `npm run db:init`.

---

## Environment Variables

| Variable       | Description                        |
|----------------|------------------------------------|
| `PORT`         | HTTP port (default 3000)           |
| `DB_HOST`      | PostgreSQL host                    |
| `DB_PORT`      | PostgreSQL port (default 5432)     |
| `DB_NAME`      | Database name                      |
| `DB_USER`      | Database user                      |
| `DB_PASSWORD`  | Database password                  |
| `JWT_SECRET`   | Secret key for signing tokens      |
| `JWT_EXPIRES_IN` | Token lifetime (default `7d`)    |
