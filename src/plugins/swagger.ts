import fp from 'fastify-plugin'
import swagger, { FastifySwaggerOptions } from '@fastify/swagger'
import swaggerUi, { FastifySwaggerUiOptions } from '@fastify/swagger-ui'

export default fp<FastifySwaggerOptions & FastifySwaggerUiOptions>(async (fastify) => {
    await fastify.register(swagger, {
        openapi: {
            info: {
                title: 'Compte API',
                description: 'Compte API documentation',
                version: '0.1.0'
            },
            servers: [
                {
                    url: 'http://localhost:3970',
                    description: 'Development server'
                }
            ]
        },
        hideUntagged: false
    })

    await fastify.register(swaggerUi, {
        routePrefix: '/documentation'
    })
})
