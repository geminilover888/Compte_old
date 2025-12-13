# Session Alias Field

## Overview
Added an optional `alias` field to the `sessions` table to allow assigning a human-readable name to a session.

## DB Schema Changes
- Table: `sessions`
- Column: `alias` (text, nullable)

## API Updates

### Admin API (`/api/admin/sessions`*)

#### Create Session
- **Endpoint**: `POST /api/admin/sessions`
- **Request Body**:
  - `alias` (string, optional): The alias for the session.

#### Update Session
- **Endpoint**: `PUT /api/admin/sessions/:id`
- **Request Body**:
  - `alias` (string, optional): Update the session alias. Set to a new string or empty string to change (logic handles `undefined` as no change).

#### Get Session / List Sessions
- **Endpoints**: 
  - `GET /api/admin/sessions`
  - `GET /api/admin/sessions/:id`
- **Response**:
  - The session object(s) in the response now include the `alias` field (string | null).

### User API (`/api/user/sessions`*)

#### Create Session
- **Endpoint**: `POST /api/user/sessions`
- **Request Body**:
  - `alias` (string, optional): The alias for the session.

#### Update Session
- **Endpoint**: `PUT /api/user/sessions/:id`
- **Request Body**:
  - `alias` (string, optional): Update the session alias.

#### Get Session / List Sessions
- **Endpoints**: 
  - `GET /api/user/sessions`
  - `GET /api/user/sessions/:id`
- **Response**:
  - The session object(s) in the response now include the `alias` field (string | null).

### WhatsApp API (`/api/whatsapp/sessions`*)

#### Create Session
- **Endpoint**: `POST /api/whatsapp/sessions`
- **Request Body**:
  - `alias` (string, optional): The alias for the session.

#### Update Session
- **Endpoint**: `PUT /api/whatsapp/sessions/:id`
- **Request Body**:
  - `alias` (string, optional): Update the session alias.

#### Get Session / List Sessions
- **Endpoints**: 
  - `GET /api/whatsapp/sessions`
  - `GET /api/whatsapp/sessions/:id`
- **Response**:
  - The session object(s) in the response now include the `alias` field (string | null).
