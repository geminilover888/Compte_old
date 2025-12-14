import { FastifyPluginAsync } from 'fastify'
import { HttpsProxyAgent } from 'https-proxy-agent'
import * as https from 'https'

import { z } from 'zod'
import { URL } from 'url'

const proxyRoutes: FastifyPluginAsync = async (fastify, opts): Promise<void> => {
    const proxySchema = z.object({
        host: z.string(),
        port: z.number().or(z.string().transform((val) => Number(val))),
        username: z.string().optional(),
        password: z.string().optional()
    })

    fastify.post('/test', async (request, reply) => {
        try {
            const { host, port, username, password } = proxySchema.parse(request.body)

            const proxyUrl = username && password
                ? `http://${username}:${password}@${host}:${port}`
                : `http://${host}:${port}`

            const agent = new HttpsProxyAgent(proxyUrl)

            // Use a reliable IP geolocation service
            const targetUrl = 'https://ipapi.co/json/';
            const url = new URL(targetUrl);

            const requestOptions: https.RequestOptions = {
                host: url.hostname,
                port: url.port || 443,
                path: url.pathname + url.search,
                method: 'GET',
                agent: agent,
                timeout: 10000, // 10s timeout
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36'
                }
            };

            try {
                const data = await new Promise<any>((resolve, reject) => {
                    const req = https.request(requestOptions, (res) => {
                        if (res.statusCode !== 200) {
                            res.resume(); // consume response data to free up memory
                            return reject(new Error(`Proxy test failed with status: ${res.statusCode} ${res.statusMessage}`));
                        }

                        let body = '';
                        res.setEncoding('utf8');
                        res.on('data', (chunk) => body += chunk);
                        res.on('end', () => {
                            try {
                                resolve(JSON.parse(body));
                            } catch (e) {
                                reject(new Error('Invalid JSON response from GeoIP service'));
                            }
                        });
                    });

                    req.on('error', (e) => {
                        reject(e);
                    });

                    req.on('timeout', () => {
                        req.destroy();
                        reject(new Error('Proxy test timed out'));
                    });

                    req.end();
                });

                return {
                    status: 'success',
                    message: 'Proxy is valid',
                    data: {
                        ip: data.ip,
                        location: {
                            city: data.city,
                            region: data.region,
                            country: data.country_name,
                            timezone: data.timezone,
                        },
                        details: data,
                        proxy: `http://${host}:${port}`
                    }
                }
            } catch (err: any) {
                throw err;
            }

        } catch (error: any) {
            fastify.log.error(error)
            const errorMessage = error instanceof z.ZodError
                ? 'Invalid request body'
                : (error.message || 'Proxy connection failed')

            return reply.code(400).send({
                status: 'error',
                error: errorMessage,
                details: error instanceof z.ZodError ? error.issues : undefined
            })
        }
    })
}

export default proxyRoutes
