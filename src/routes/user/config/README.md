# User Global Config Endpoint Documentation

Base URL: `/user/config`

## Overview
This endpoint allows authenticated users to fetch the current global configuration. Only public configuration fields are returned—sensitive data like proxy credentials are excluded.

**Authentication**: Requires User or Admin authentication.

## Response Type (PublicGlobalConfig)

```typescript
interface PublicGlobalConfig {
  minMessageInterval: number | null;      // Minimum delay between messages (ms)
  maxMessageInterval: number | null;      // Maximum delay between messages (ms)
  maxConsecutiveMessageCount: number | null; // Max consecutive messages allowed
  maxGroupMembers: number | null;         // Maximum members allowed in a group
  scalingFactor: number | null;           // Multiplier for scaling adjustments
  scalingCeiling: number | null;          // Upper limit for scaling operations
  scalingCeilingIncrement: number | null; // Adjustment step for scaling ceiling
  initialSessionLinks: number | null;     // Initial links created per session
  maxLinksPerUser: number | null;         // Maximum links a user can have
  isGroupServiceRunning: boolean | null;  // Whether group service is active
  updatedAt: Date | null;                 // Last updated timestamp
}
```

## Endpoints

### GET `/`
Retrieves the current public global configuration.

**Response Example**:
```json
{
  "minMessageInterval": 1000,
  "maxMessageInterval": 5000,
  "maxConsecutiveMessageCount": 5,
  "maxGroupMembers": 50,
  "scalingFactor": 1.5,
  "scalingCeiling": 60,
  "scalingCeilingIncrement": 10,
  "initialSessionLinks": 2,
  "maxLinksPerUser": 100,
  "isGroupServiceRunning": true,
  "updatedAt": "2025-12-12T13:42:25.000Z"
}
```

**Error Responses**:
| Status | Description |
|--------|-------------|
| 401    | Unauthorized - Missing or invalid authentication |
| 404    | Global config not found |

## Excluded Fields
The following fields are **not** returned by this endpoint:
- `id` - Internal database identifier
- `proxyHost` - Default proxy host
- `proxyPort` - Default proxy port  
- `proxyUsername` - Proxy authentication username
- `proxyPassword` - Proxy authentication password
