const { json } = require('./utils/firebase-admin');

exports.handler = async () => {
  return json(200, {
    status: 'ok',
    service: 'internship-portal-api',
    timestamp: new Date().toISOString(),
  });
};
