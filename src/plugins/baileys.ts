import fp from 'fastify-plugin'
import { BaileysService } from '../services/baileys-service'

// Use TypeScript module augmentation to declare the type of server.baileys to be BaileysService
declare module 'fastify' {
    export interface FastifyInstance {
        baileys: BaileysService
    }
}

export default fp(async (fastify) => {
    const baileysService = new BaileysService(fastify)

    fastify.decorate('baileys', baileysService)

    fastify.addHook('onReady', async () => {
        if (process.env.DISABLE_BAILEYS_INIT === 'true') {
            fastify.log.info('Skipping Baileys sessions initialization (DISABLE_BAILEYS_INIT=true)')
            return
        }
        fastify.log.info('Initializing Baileys sessions...')
        await baileysService.initSessions(fastify)
        fastify.log.info('Baileys sessions initialized')
    })
})
