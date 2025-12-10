import { test } from 'node:test'
import * as assert from 'node:assert'
import { build } from '../helper'

test('Admin Routes', async (t) => {
    const app = await build(t as any)

    // 1. Global Config
    await t.test('Global Config - Default Seed', async (t) => {
        const res = await app.inject({
            url: '/admin/config',
            method: 'GET'
        })
        assert.strictEqual(res.statusCode, 200)
        const config = JSON.parse(res.payload)
        assert.strictEqual(config.minMessageInterval, 1000)
    })

    await t.test('Global Config - Update', async (t) => {
        const res = await app.inject({
            url: '/admin/config',
            method: 'PUT',
            payload: {
                minMessageInterval: 2000
            }
        })
        assert.strictEqual(res.statusCode, 200)
        const config = JSON.parse(res.payload)
        assert.strictEqual(config.minMessageInterval, 2000)
    })

    // 2. Users
    let userId: number
    await t.test('Users - Create', async (t) => {
        const res = await app.inject({
            url: '/admin/users',
            method: 'POST',
            payload: {
                username: 'testadmin',
                passwordHash: 'password123',
                role: 'admin'
            }
        })
        assert.strictEqual(res.statusCode, 200)
        const user = JSON.parse(res.payload)
        assert.ok(user.id)
        userId = user.id
        assert.strictEqual(user.username, 'testadmin')
    })

    await t.test('Users - Read', async (t) => {
        const res = await app.inject({
            url: `/admin/users/${userId}`,
            method: 'GET'
        })
        assert.strictEqual(res.statusCode, 200)
        const user = JSON.parse(res.payload)
        assert.strictEqual(user.id, userId)
    })

    // 3. Sessions
    let sessionId: number
    await t.test('Sessions - Create', async (t) => {
        const res = await app.inject({
            url: '/admin/sessions',
            method: 'POST',
            payload: {
                ownerId: userId,
                fingerprint: 'test-fingerprint',
                phoneNumber: '1234567890'
            }
        })
        assert.strictEqual(res.statusCode, 200)
        const session = JSON.parse(res.payload)
        assert.ok(session.id)
        sessionId = session.id
    })

    // 4. Group Chats
    let groupId: number
    await t.test('Group Chats - Create', async (t) => {
        const res = await app.inject({
            url: '/admin/group-chats',
            method: 'POST',
            payload: {
                ownerId: userId
            }
        })
        assert.strictEqual(res.statusCode, 200)
        const group = JSON.parse(res.payload)
        assert.ok(group.id)
        groupId = group.id
    })

    // 5. Links
    await t.test('Links - Create', async (t) => {
        const res = await app.inject({
            url: '/admin/links',
            method: 'POST',
            payload: {
                sourceSessionId: sessionId,
                linkType: 'group',
                targetGroupChatId: groupId,
                config: {
                    interactionStrength: 5,
                    nextInteractionScheduled: new Date().toISOString()
                }
            }
        })

        // It might fail if database relations verify foreign keys strictly and we didn't insert dependent data correctly or if types are mismatched.
        // However, we just inserted session and group manually.
        if (res.statusCode !== 200) {
            console.log(res.payload)
        }
        assert.strictEqual(res.statusCode, 200)
        const link = JSON.parse(res.payload)
        assert.ok(link.id)
    })

})
