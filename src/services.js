'use strict';

class ValidationError extends Error {
    constructor(message, field = null, messageKey) {
        super(message);
        this.name = 'ValidationError';
        this.statusCode = 422;
        this.field = field;
        this.messageKey = messageKey;
    }
}

const FIELD_DEFINITIONS = {
    address: { label: 'Địa chỉ', maxlength: 200, autocomplete: 'street-address' },
    city: { label: 'Thành phố', maxlength: 100, autocomplete: 'address-level2' },
    company_name: { label: 'Tên doanh nghiệp', maxlength: 160, autocomplete: 'organization' },
    dob: { label: 'Ngày sinh', type: 'date', autocomplete: 'bday' },
    first_name: { label: 'Tên', maxlength: 100, autocomplete: 'given-name' },
    last_name: { label: 'Họ', maxlength: 100, autocomplete: 'family-name' },
    phone: { label: 'Số điện thoại Mỹ', maxlength: 14, inputmode: 'tel', autocomplete: 'tel' },
    state: { label: 'Tiểu bang', maxlength: 2, autocomplete: 'address-level1' },
    zipcode: { label: 'ZIP code', maxlength: 5, inputmode: 'numeric', autocomplete: 'postal-code' },
};

const METADATA_LABELS = {
    case_reference: 'Mã hồ sơ',
    purpose: 'Mục đích tra cứu',
};

const SERVICES = {
    ssn_dob_3: {
        id: 'ssn_dob_3',
        name: 'SSN + DOB 3',
        description: 'Tra cứu bằng họ tên, địa chỉ và ZIP code.',
        estimatedCost: 1.4,
        fields: ['first_name', 'last_name', 'address', 'zipcode'],
    },
    ssn_dob_5: {
        id: 'ssn_dob_5',
        name: 'SSN + DOB 5',
        description: 'Tra cứu bằng họ tên và địa chỉ đầy đủ.',
        estimatedCost: 1.9,
        fields: ['first_name', 'last_name', 'address', 'city', 'state', 'zipcode'],
    },
    phone_to_ssn: {
        id: 'phone_to_ssn',
        name: 'Phone to SSN',
        description: 'Tra cứu SSN bằng số điện thoại Mỹ.',
        estimatedCost: 1.5,
        fields: ['phone'],
    },
    license_number: {
        id: 'license_number',
        name: 'DL Number',
        description: 'Tra cứu số giấy phép lái xe bằng thông tin định danh.',
        estimatedCost: 2,
        fields: ['first_name', 'last_name', 'address', 'city', 'state', 'zipcode', 'dob'],
    },
    credit_score: {
        id: 'credit_score',
        name: 'Credit Score 3',
        description: 'Tra cứu credit score bằng thông tin định danh.',
        estimatedCost: 1,
        fields: ['first_name', 'last_name', 'address', 'city', 'state', 'zipcode', 'dob'],
    },
    ein: {
        id: 'ein',
        name: 'EIN',
        description: 'Tra cứu EIN bằng tên và địa chỉ doanh nghiệp.',
        estimatedCost: 4,
        fields: ['company_name', 'address', 'city', 'state', 'zipcode'],
    },
};

function requireText(value, field, maximumLength) {
    const label = FIELD_DEFINITIONS[field]?.label || METADATA_LABELS[field] || 'Trường này';
    if (typeof value !== 'string') throw new ValidationError(`${label} là bắt buộc.`, field, 'errors.required');
    const normalized = value.trim().replace(/\s+/g, ' ');
    if (!normalized) throw new ValidationError(`${label} là bắt buộc.`, field, 'errors.required');
    if (normalized.length > maximumLength) throw new ValidationError(`${label} quá dài.`, field, 'errors.tooLong');
    return normalized;
}

function containsSensitivePii(value) {
    const text = String(value || '');
    return /\b\d{3}[- ]?\d{2}[- ]?\d{4}\b/.test(text)
        || /\b\d{4}-\d{2}-\d{2}\b/.test(text)
        || /(?:\+?1[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}\b/.test(text);
}

function normalizeField(field, value) {
    if (field === 'phone') {
        const phone = String(value || '').replace(/\D/g, '');
        if (phone.length !== 10) throw new ValidationError('Số điện thoại phải có đúng 10 chữ số.', field, 'errors.phone');
        return phone;
    }
    if (field === 'state') {
        const state = String(value || '').trim().toUpperCase();
        if (!/^[A-Z]{2}$/.test(state)) throw new ValidationError('Tiểu bang phải gồm hai ký tự.', field, 'errors.state');
        return state;
    }
    if (field === 'zipcode') {
        const zipcode = String(value || '').trim();
        if (!/^\d{5}$/.test(zipcode)) throw new ValidationError('ZIP code phải có đúng năm chữ số.', field, 'errors.zipcode');
        return zipcode;
    }
    if (field === 'dob') {
        const dob = String(value || '').trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(dob)) throw new ValidationError('Ngày sinh phải theo định dạng YYYY-MM-DD.', field, 'errors.dobFormat');
        const date = new Date(`${dob}T00:00:00Z`);
        if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== dob || date > new Date()) {
            throw new ValidationError('Ngày sinh không hợp lệ.', field, 'errors.dobInvalid');
        }
        return dob;
    }

    return requireText(value, field, FIELD_DEFINITIONS[field].maxlength || 200);
}

function getService(serviceId) {
    const service = SERVICES[serviceId];
    if (!service) throw new ValidationError('Dịch vụ tra cứu không hợp lệ.', 'service', 'errors.invalidService');
    return service;
}

function validateLookupRequest(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw new ValidationError('Nội dung yêu cầu không hợp lệ.', null, 'errors.invalidRequest');
    }

    const service = getService(body.service);
    if (!body.consent_confirmed) {
        throw new ValidationError('Bạn phải xác nhận đã có quyền và consent phù hợp.', 'consent_confirmed', 'errors.consent');
    }

    const purpose = requireText(body.purpose, 'purpose', 200);
    if (purpose.length < 4) throw new ValidationError('Mục đích tra cứu phải có ít nhất bốn ký tự.', 'purpose', 'errors.purposeLength');
    const caseReference = requireText(body.case_reference, 'case_reference', 100);
    if (caseReference.length < 3) throw new ValidationError('Mã hồ sơ phải có ít nhất ba ký tự.', 'case_reference', 'errors.referenceLength');
    if (containsSensitivePii(purpose)) throw new ValidationError('Không nhập SSN, DOB hoặc số điện thoại vào mục đích.', 'purpose', 'errors.sensitive');
    if (containsSensitivePii(caseReference)) throw new ValidationError('Không dùng SSN, DOB hoặc số điện thoại làm mã hồ sơ.', 'case_reference', 'errors.sensitive');

    if (!body.input || typeof body.input !== 'object' || Array.isArray(body.input)) {
        throw new ValidationError('Thông tin tra cứu không hợp lệ.', 'input', 'errors.invalidLookupInput');
    }

    const input = {};
    for (const field of service.fields) input[field] = normalizeField(field, body.input[field]);

    return { caseReference, input, purpose, service };
}

function publicServices() {
    return Object.values(SERVICES).map((service) => ({
        description: service.description,
        estimated_cost: service.estimatedCost,
        fields: service.fields.map((field) => ({ id: field, ...FIELD_DEFINITIONS[field] })),
        id: service.id,
        name: service.name,
    }));
}

module.exports = {
    FIELD_DEFINITIONS,
    SERVICES,
    ValidationError,
    containsSensitivePii,
    getService,
    publicServices,
    validateLookupRequest,
};
