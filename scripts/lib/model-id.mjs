export const MODEL_ID_RE = /^[A-Za-z0-9._:/[\]+-]{1,128}$/
export const isValidModelId = model => typeof model === 'string' && MODEL_ID_RE.test(model)
