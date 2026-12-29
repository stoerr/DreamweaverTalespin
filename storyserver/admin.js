const {timingSafeEqual} = require('crypto');

function matchesAdminToken(provided, configured) {
    if (!configured || typeof provided !== 'string') return false;
    const actual = Buffer.from(provided, 'utf8');
    const expected = Buffer.from(configured, 'utf8');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

module.exports = {matchesAdminToken};
