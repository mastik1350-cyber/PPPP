// Builders for the tool (function) declaration schemas.

// ---- the tools of the model ----
const OBJ = (properties, required) => ({ type: 'OBJECT', properties, ...(required ? { required } : {}) });
const NUM = d => ({ type: 'INTEGER', description: d });
const STR = d => ({ type: 'STRING', description: d });

module.exports = { NUM, OBJ, STR };
