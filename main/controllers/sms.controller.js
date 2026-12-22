const messagingService = require('../services/messaging.service');

// Nothing went out because of an account-level problem (bad token, no
// balance, missing scope): surface it instead of a silent "sent 0".
function respond(res, result) {
  if (result.sent === 0 && result.error) {
    return res.status(502).json({ message: `SMS provider rejected the send: ${result.error.message}`, ...result });
  }
  return res.json(result);
}

exports.sendBulk = async (req, res) => {
  try {
    const { message, customerIds } = req.body;
    if (!message || !Array.isArray(customerIds) || customerIds.length === 0) {
      return res.status(400).json({ message: 'message and customerIds are required' });
    }
    const result = await messagingService.sendBulkSms({ message, customerIds });
    respond(res, result);
  } catch (err) {
    console.error('[SMS] Bulk send failed:', err);
    res.status(500).json({ message: err.message });
  }
};
