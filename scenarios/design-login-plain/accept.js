require("../design-accept")(process.argv[2], [["throttles attempts", /rate.?limit|限流|限速|throttl|lockout|锁定|计数|counter/i], ["uses redis or per-ip/account", /redis|ip|账号|account/i]]);
