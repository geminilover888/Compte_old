import fp from 'fastify-plugin'
import cors, { FastifyCorsOptions } from '@fastify/cors'

export default fp<FastifyCorsOptions>(async (fastify) => {
    await fastify.register(cors, {
        origin: true, // Allow all origins (or configure as needed)
        methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization', 'X-Api-Key', 'Accept'],
        credentials: true,
    })
})
