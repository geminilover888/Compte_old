# Group Chat API Documentation

## Admin Routes
**Base URL**: `/admin/group-chats`
**Headers**: `Authorization: Bearer <admin_token>`

### 1. List Group Chats
- **Method**: `GET`
- **Path**: `/`
- **Response**: Array of GroupChat objects.
```json
[
  {
    "id": 1,
    "groupChatId": "1203630239828@g.us",
    "ownerId": 5,
    "metadata": { "targetNumberOfUser": 50 },
    "createdAt": "2024-12-12T10:00:00Z"
  }
]
```

### 2. Create Group Chat
Creates a group on WhatsApp via an active admin session and stores it in the database.
- **Method**: `POST`
- **Path**: `/`
- **Body**:
```typescript
{
  subject: string;           // Name of the group
  participants?: string[];   // Optional: List of phone numbers to add initially
  targetNumberOfUser: number; // Max capacity target
}
```
- **Example**:
```json
{
  "subject": "Community Chat",
  "participants": ["628123456789"],
  "targetNumberOfUser": 100
}
```
- **Response**: Created GroupChat object.

---

## User Routes
**Base URL**: `/user/group-chats`
**Headers**: `Authorization: Bearer <user_token>`

### 1. List Groups (Joined vs Not Joined)
Fetches all groups and categorizes them based on whether the specified session is a participant. Also fetches current participant counts from WhatsApp.
- **Method**: `GET`
- **Path**: `/`
- **Query Params**:
  - `sessionId`: string (Required, the user's session ID)
- **Response**:
```typescript
{
  joined: Array<GroupChat & { totalParticipants: number }>;
  notJoined: Array<GroupChat & { totalParticipants: number }>;
}
```
- **Example Response**:
```json
{
  "joined": [
    {
      "id": 1,
      "groupChatId": "123@g.us",
      "metadata": { "targetNumberOfUser": 50 },
      "totalParticipants": 15
      // ... other fields
    }
  ],
  "notJoined": [
    {
      "id": 2,
      "groupChatId": "456@g.us",
      "metadata": { "targetNumberOfUser": 100 },
      "totalParticipants": 99
      // ... other fields
    }
  ]
}
```

### 2. Join Group
Attempts to add the user's session to the group.
- **Logic**:
  - Checks if user has reached `maxGroupJoin` limit (defined in user metadata).
  - Checks if group is full (`targetNumberOfUser`).
  - 50% chance to join via Invite Code (user stays passive).
  - 50% chance to be added by Admin (admin adds user).
  - If user owns the session (`isOwned`), 50% chance to be promoted to Admin.
- **Method**: `POST`
- **Path**: `/:id/join` (where `:id` is the database ID of the group)
- **Body**:
```json
{
  "sessionId": "123"
}
```
- **Response**:
```json
{
  "success": true,
  "method": "invite", // "invite" or "add"
  "promoted": false   // Whether the user was promoted to admin
}
```
- **Common Errors**:
  - 403: `Max group join limit reached (10)`
  - 403: `Group is full`
  - 404: `Group not found`
  - 503: `System busy` (No admin session available to perform the action)
