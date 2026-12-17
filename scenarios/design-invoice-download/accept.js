require("../design-accept")(process.argv[2], [["checks ownership", /customer_id|owner|belong|归属|本人|所属/i], ["rejects others", /403|404|forbidden|not found|拒绝|无权/i]]);
