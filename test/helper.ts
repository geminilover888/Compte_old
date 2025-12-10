import * as path from 'node:path'
import 'dotenv/config'
import * as test from 'node:test'
import Fastify from 'fastify'
import App from '../src/app'

export type TestContext = {
  after: typeof test.after
}

// Automatically build and tear down our instance
async function build(t: TestContext) {
  const app = Fastify({
    logger: false
  })

  await app.register(App)
  await app.ready()

  // Tear down our app after we are done
  t.after(() => app.close())

  return app
}

export {
  build
}
