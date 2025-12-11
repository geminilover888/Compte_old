# Global Config Admin Endpoint Documentation

Base URL: `/admin/config`

## Overview
This endpoint manages the singleton global configuration for the system. There is only one configuration record, which controls system-wide parameters for message timing, scaling, and limits.

**Authentication**: Requires Admin privileges.

## Data Model (GlobalConfig)

Since this is a singleton configuration, the "List" view is just a form view of the single record.

| Field | Type | Description | Default | UI/Display Notes |
|---|---|---|---|---|
| `id` | Integer | Unique identifier | - | Hidden or Read-only |
| `minMessageInterval` | Integer | Minimum time (ms) between messages | 1000 | Number Input (Suffix: "ms") |
| `maxMessageInterval` | Integer | Maximum time (ms) between messages | 5000 | Number Input (Suffix: "ms") |
| `maxMessagesPerTurn` | Integer | Max messages sent in a single "turn" | 3 | Number Input |
| `maxConsecutiveMessageCount` | Integer | Max consecutive messages allowed | 5 | Number Input |
| `maxGroupMembers` | Integer | Maximum members allowed in a group | 50 | Number Input |
| `scalingFactor` | Float | Multiplier for system scaling adjustments | 1.0 | Number Input (Step: 0.1) |
| `scalingCeiling` | Integer | Upper limit for scaling operations | 60 | Number Input |
| `scalingCeilingIncrement` | Integer | Adjustment step for the scaling ceiling | 10 | Number Input |
| `maxLinksPerUser` | Integer | Maximum number of links a user can have | 100 | Number Input |
| `updatedAt` | Timestamp | Last updated timestamp | - | Display Date/Time, Read-only |

## Endpoints

### 1. Get Configuration
- **Method**: `GET`
- **Path**: `/`
- **Description**: Retrieves the current global configuration settings.
- **Response**: GlobalConfig object.

**UI Recommendation**:
- Because there is only one config, do not use a table.
- Use a **Settings Form** or **Control Panel** layout.
- Fetch the data on load and populate the form fields.

### 2. Update Configuration
- **Method**: `PUT`
- **Path**: `/`
- **Body**: Partial GlobalConfig object.
  ```json
  {
    "minMessageInterval": 1000,
    "maxMessageInterval": 5000,
    "maxMessagesPerTurn": 3,
    "maxConsecutiveMessageCount": 5,
    "maxGroupMembers": 50,
    "scalingFactor": 1.0,
    "scalingCeiling": 60,
    "scalingCeilingIncrement": 10,
    "maxLinksPerUser": 100
  }
  ```
- **Description**: Updates the global configuration. All fields are optional; only provided fields will be updated. `updatedAt` is automatically handled by the server.
- **Response**: Updated GlobalConfig object.

**UI Recommendation**:
- "Save Changes" button at the bottom of the form.
- Show a success toast/notification upon successful update.
- Validate that `minMessageInterval` <= `maxMessageInterval` before sending (if possible, though backend should ideally handle logic).
