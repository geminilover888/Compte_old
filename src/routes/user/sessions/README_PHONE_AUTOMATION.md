# API Changes: Phone Number Automation

## Overview
The session creation process has been updated to remove the requirement for manually entering a phone number. The phone number is now automatically extracted from the Baileys session upon successful authentication.

## API Updates

### 1. Create Session (Admin & User)
- **Endpoint**: `POST /api/admin/sessions` and `POST /api/user/sessions`
- **Change**: The `phoneNumber` field in the request body is now **OPTIONAL**.
- **Behavior**:
    - If `phoneNumber` is omitted, the session is created with a `null` phone number.
    - If `phoneNumber` is provided, it behaves as before (although it might be overwritten by the actual authenticated number).

#### Request Body Example (New)
```json
{
  "useProxy": true,
  "usePairingCode": false,
  "proxy": { ... }
}
```

### 2. Session Data Update
- The `phoneNumber` field on the Session object will be `null` initially when created without a phone number.
- Once the user scans the QR code and the session connects:
    - The backend will automatically extract the phone number from the WhatsApp session.
    - The Session object in the database will be updated with the correct `phoneNumber`.
    - Subsequent `GET /api/user/sessions` or `GET /api/admin/sessions/:id` calls will return the populated `phoneNumber`.

## Frontend Implications
- **Form Validation**: Remove the "required" validation for the phone number field in the "Create Session" form.
- **UI Display**: Handle the case where a session might temporarily have no phone number (e.g., display "Pending..." or "Waiting for QR Scan").
