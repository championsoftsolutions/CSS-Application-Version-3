const fs = require('fs');
const path = require('path');

async function dbConfigSetup(params) {
    let fname = path.join("./config/dbuser.json");
    try {
        const JsonData = fs.readFileSync(fname);
        const JsonData1 = JSON.parse(JsonData);
        const output = JsonData1.display.findIndex((x) => x.lable == params)
        const dbuserdetails = JsonData1.database[output];
         return dbuserdetails;
    } catch (error) {
        throw new APIError(ErrorCode.DB_CONFIG_ERROR, error.message)
    }
}
module.exports.dbConfigSetup = dbConfigSetup;