# Group Chats Admin Endpoint Documentation

Base URL: `/admin/group-chats`

## Overview
This endpoint allows for the management of Group Chats. Currently, it supports listing, retrieving, updating, and deleting group chat records.

**Authentication**: Requires Admin privileges.

> **Note**: There is currently no `POST` (Create) endpoint exposed for Group Chats in this admin route. Group chats are likely created via other processes or not manually creatable here.

## Data Model (GroupChat)

| Field | Type | Description | UI/Display Notes |
|---|---|---|---|
| `id` | Integer | Unique identifier | Display in table, Read-only |
| `groupChatId` | String | External or System Group ID | Display in table |
| `ownerId` | Integer | ID of the User who owns/created the group | Reference to Users table |
| `metadata` | JSON | Configuration metadata | See below |
| `createdAt` | Timestamp | Creation data | Display date |

### Metadata Object
```json
{
  "targetNumberOfUser": 0 // Integer: Desired member count
}
```

## Endpoints

### 1. List Group Chats
- **Method**: `GET`
- **Path**: `/`
- **Description**: Retrieves a list of all group chats.
- **Response**: Array of GroupChat objects.

**UI Recommendation**:
- Data Table.
- Columns: ID, Group Chat ID, Owner ID, Target Members (from metadata), Created At.
- Actions: Edit, Delete.

### 2. Get Group Chat
- **Method**: `GET`
- **Path**: `/:id`
- **Description**: Get details of a single group chat.
- **Response**: GroupChat object.

### 3. Update Group Chat
- **Method**: `PUT`
- **Path**: `/:id`
- **Body**: Partial GroupChat object.
  ```json
  {
    "groupChatId": "123456789-123456@g.us",
    "ownerId": 45,
    "metadata": {
      "targetNumberOfUser": 50
    }
  }
  ```
- **Response**: Updated GroupChat object.

**UI Recommendation**:
- Edit Form.
- Fields:
    - Group Chat ID (Text Input)
    - Owner ID (Number Input or User Search/Select)
    - Target Number of Users (Number Input - mapped to `metadata.targetNumberOfUser`)

### 4. Delete Group Chat
- **Method**: `DELETE`
- **Path**: `/:id`
- **Description**: Permanently remove a group chat record.
- **Response**: Deleted GroupChat object.

**UI Recommendation**:
- Confirmation dialog.
