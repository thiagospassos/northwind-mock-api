const { describe, it, before, after } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const jwt = require('jsonwebtoken')
const request = require('supertest')

const trackedDb = path.join(__dirname, '..', 'db.json')
const sha256 = file =>
    crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')

const RESOURCES = [
    'categories',
    'products',
    'customers',
    'employees',
    'regions',
    'shippers',
    'suppliers',
    'orders'
]

let app
let tmpDir
let trackedHash
let token

function validSupplier(address = {}) {
    return {
        companyName: 'Test Co',
        contactName: 'Test Person',
        contactTitle: 'Owner',
        address: {
            street: '1 George St',
            city: 'Sydney',
            region: 'NSW',
            postalCode: '2000',
            country: 'Australia',
            ...address
        }
    }
}

before(async () => {
    trackedHash = sha256(trackedDb)
    // Point the server at a throwaway copy so tests never modify db.json
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'northwind-api-'))
    const tmpDb = path.join(tmpDir, 'db.json')
    fs.copyFileSync(trackedDb, tmpDb)
    process.env.DB_FILE = tmpDb
    app = require('../server')

    const res = await request(app)
        .post('/auth/login')
        .send({ email: 'john@smith.com', password: 'john' })
    token = res.body.access_token
})

after(() => {
    assert.equal(sha256(trackedDb), trackedHash, 'db.json must not change')
    fs.rmSync(tmpDir, { recursive: true, force: true })
})

const auth = req => req.set('Authorization', `Bearer ${token}`)

describe('GET /', () => {
    // The deploy pipeline smoke-tests `/` without credentials
    it('serves the home page without authentication', async () => {
        const res = await request(app).get('/')
        assert.equal(res.status, 200)
        assert.match(res.headers['content-type'], /text\/html/)
    })
})

describe('POST /auth/login', () => {
    it('returns an access token for valid credentials', async () => {
        const res = await request(app)
            .post('/auth/login')
            .send({ email: 'jane@smith.com', password: 'jane' })
        assert.equal(res.status, 200)
        assert.equal(typeof res.body.access_token, 'string')
        const payload = jwt.decode(res.body.access_token)
        assert.equal(payload.email, 'jane@smith.com')
        assert.equal(payload.name, 'Jane Smith')
    })

    it('returns 401 for a wrong password', async () => {
        const res = await request(app)
            .post('/auth/login')
            .send({ email: 'john@smith.com', password: 'wrong' })
        assert.equal(res.status, 401)
        assert.deepEqual(res.body, {
            status: 401,
            message: 'Incorrect email or password'
        })
    })

    it('returns 401 for an unknown user', async () => {
        const res = await request(app)
            .post('/auth/login')
            .send({ email: 'nobody@example.com', password: 'john' })
        assert.equal(res.status, 401)
    })
})

describe('authorization', () => {
    it('returns 401 without a token', async () => {
        const res = await request(app).get('/products')
        assert.equal(res.status, 401)
        assert.equal(res.body.message, 'Bad authorization header')
    })

    it('returns 401 for a non-Bearer authorization header', async () => {
        const res = await request(app)
            .get('/products')
            .set('Authorization', `Basic ${token}`)
        assert.equal(res.status, 401)
        assert.equal(res.body.message, 'Bad authorization header')
    })

    it('returns 401 for a malformed token', async () => {
        const res = await request(app)
            .get('/products')
            .set('Authorization', 'Bearer not-a-jwt')
        assert.equal(res.status, 401)
        assert.equal(res.body.message, 'Error: access_token is not valid')
    })

    it('returns 401 for a token signed with another secret', async () => {
        const forged = jwt.sign({ email: 'john@smith.com' }, 'other-secret')
        const res = await request(app)
            .get('/products')
            .set('Authorization', `Bearer ${forged}`)
        assert.equal(res.status, 401)
        assert.equal(res.body.message, 'Error: access_token is not valid')
    })

    it('returns 401 for an expired token', async () => {
        const expired = jwt.sign({ email: 'john@smith.com' }, '123456789', {
            expiresIn: -10
        })
        const res = await request(app)
            .get('/products')
            .set('Authorization', `Bearer ${expired}`)
        assert.equal(res.status, 401)
    })
})

describe('authenticated GET', () => {
    for (const resource of RESOURCES) {
        it(`GET /${resource} returns a non-empty list`, async () => {
            const res = await auth(request(app).get(`/${resource}`))
            assert.equal(res.status, 200)
            assert.ok(Array.isArray(res.body))
            assert.ok(res.body.length > 0)
        })
    }

    it('GET /products/1 returns a single item', async () => {
        const res = await auth(request(app).get('/products/1'))
        assert.equal(res.status, 200)
        assert.equal(res.body.id, 1)
    })
})

describe('GET /user', () => {
    it('returns the decoded token payload', async () => {
        const res = await auth(request(app).get('/user'))
        assert.equal(res.status, 200)
        assert.equal(res.body.email, 'john@smith.com')
        assert.equal(res.body.name, 'John Smith')
    })
})

describe('POST /orders validation', () => {
    const post = body => auth(request(app).post('/orders')).send(body)

    it('requires customerID, employeeID and orderDate', async () => {
        const res = await post({})
        assert.equal(res.status, 422)
        assert.deepEqual(res.body.errors, [
            { customerID: ['Required'] },
            { employeeID: ['Required'] },
            { orderDate: ['Required'] }
        ])
    })

    it('rejects unknown customer and employee ids', async () => {
        const res = await post({
            customerID: 'NOPE!',
            employeeID: 9999,
            orderDate: '1997-01-01'
        })
        assert.equal(res.status, 422)
        assert.deepEqual(res.body.errors, [
            { customerID: ['Invalid'] },
            { employeeID: ['Invalid'] }
        ])
    })

    it('rejects an unparseable orderDate', async () => {
        const res = await post({
            customerID: 'ALFKI',
            employeeID: 1,
            orderDate: 'not a date'
        })
        assert.equal(res.status, 422)
        assert.deepEqual(res.body.errors, [{ orderDate: ['Invalid'] }])
    })

    it('rejects an orderDate in the future', async () => {
        const future = new Date(Date.now() + 7 * 24 * 3600 * 1000)
        const res = await post({
            customerID: 'ALFKI',
            employeeID: 1,
            orderDate: future.toISOString()
        })
        assert.equal(res.status, 422)
        assert.deepEqual(res.body.errors, [{ orderDate: ['FutureDate'] }])
    })

    it('creates a valid order', async () => {
        const res = await post({
            customerID: 'ALFKI',
            employeeID: 1,
            orderDate: '1998-05-01'
        })
        assert.equal(res.status, 201)
        assert.equal(res.body.customerID, 'ALFKI')
        assert.ok(res.body.id)
    })
})

describe('POST/PUT /suppliers validation', () => {
    const post = body => auth(request(app).post('/suppliers')).send(body)

    it('requires the top-level fields', async () => {
        const res = await post({})
        assert.equal(res.status, 422)
        assert.deepEqual(res.body.errors, {
            companyName: 'Required',
            contactName: 'Required',
            contactTitle: 'Required',
            address: 'Required'
        })
    })

    it('requires every address field', async () => {
        const res = await post({ ...validSupplier(), address: {} })
        assert.equal(res.status, 422)
        assert.deepEqual(res.body.errors, {
            'address.street': 'Required',
            'address.city': 'Required',
            'address.region': 'Required',
            'address.postalCode': 'Required',
            'address.country': 'Required'
        })
    })

    for (const postalCode of ['200', '20000']) {
        it(`rejects Australian postcode "${postalCode}"`, async () => {
            const res = await post(validSupplier({ postalCode }))
            assert.equal(res.status, 422)
            assert.deepEqual(res.body.errors, {
                'address.postalCode': 'Invalid'
            })
        })
    }

    it('applies the postcode rule case-insensitively', async () => {
        const res = await post(
            validSupplier({ country: 'AUSTRALIA', postalCode: '20000' })
        )
        assert.equal(res.status, 422)
        assert.deepEqual(res.body.errors, { 'address.postalCode': 'Invalid' })
    })

    it('accepts a 4-digit Australian postcode', async () => {
        const res = await post(validSupplier({ postalCode: '2000' }))
        assert.equal(res.status, 201)
        assert.equal(res.body.address.postalCode, '2000')
        assert.ok(res.body.id)
    })

    it('does not apply the 4-digit rule to other countries', async () => {
        const res = await post(
            validSupplier({ country: 'USA', postalCode: '90210' })
        )
        assert.equal(res.status, 201)
    })

    it('validates PUT /suppliers/:id as well', async () => {
        const res = await auth(request(app).put('/suppliers/1')).send(
            validSupplier({ postalCode: '20000' })
        )
        assert.equal(res.status, 422)
        assert.deepEqual(res.body.errors, { 'address.postalCode': 'Invalid' })
    })
})
