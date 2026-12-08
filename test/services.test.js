'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');

const { SERVICES, ValidationError, publicServices, validateLookupRequest } = require('../src/services');

const expectedFields = {
    credit_score: ['first_name', 'last_name', 'address', 'city', 'state', 'zipcode', 'dob'],
    ein: ['company_name', 'address', 'city', 'state', 'zipcode'],
    license_number: ['first_name', 'last_name', 'address', 'city', 'state', 'zipcode', 'dob'],
    phone_to_ssn: ['phone'],
    ssn_dob_3: ['first_name', 'last_name', 'address', 'zipcode'],
    ssn_dob_5: ['first_name', 'last_name', 'address', 'city', 'state', 'zipcode'],
};

const inputByField = {
    address: '  10 Main   Street ', city: ' Austin ', company_name: ' Example LLC ', dob: '1990-02-28',
    first_name: ' Jane ', last_name: ' Doe ', phone: '(202) 555-0123', state: 'tx', zipcode: '78701',
};

test('maps all six task types to the documented fields', () => {
    assert.deepEqual(Object.keys(SERVICES).sort(), Object.keys(expectedFields).sort());
    for (const [service, fields] of Object.entries(expectedFields)) assert.deepEqual(SERVICES[service].fields, fields);
    assert.equal(publicServices().length, 6);
});

test('validates and normalizes every service payload', () => {
    for (const [service, fields] of Object.entries(expectedFields)) {
        const result = validateLookupRequest({
            case_reference: `CASE-${service}`,
            consent_confirmed: true,
            input: Object.fromEntries(fields.map((field) => [field, inputByField[field]])),
            purpose: 'Authorized identity verification',
            service,
        });
        assert.equal(result.service.id, service);
        if (fields.includes('phone')) assert.equal(result.input.phone, '2025550123');
        if (fields.includes('state')) assert.equal(result.input.state, 'TX');
        if (fields.includes('address')) assert.equal(result.input.address, '10 Main Street');
    }
});

test('rejects invalid normalized values, consent, and PII in audit metadata', () => {
    const base = {
        case_reference: 'CASE-1', consent_confirmed: true,
        input: { phone: '2025550123' }, purpose: 'Authorized review', service: 'phone_to_ssn',
    };
    assert.throws(() => validateLookupRequest({ ...base, input: { phone: '123' } }), ValidationError);
    assert.throws(() => validateLookupRequest({ ...base, consent_confirmed: false }), /consent/i);
    assert.throws(() => validateLookupRequest({ ...base, purpose: 'Review 202-555-0123' }), /Không nhập/);
    assert.throws(() => validateLookupRequest({ ...base, case_reference: '1990-01-01' }), /Không dùng/);
});

test('rejects impossible dates', () => {
    const input = { address: '10 Main St', city: 'Austin', dob: '2023-02-29', first_name: 'Jane', last_name: 'Doe', state: 'TX', zipcode: '78701' };
    assert.throws(() => validateLookupRequest({
        case_reference: 'CASE-DATE', consent_confirmed: true, input,
        purpose: 'Authorized review', service: 'credit_score',
    }), /không hợp lệ/);
});
