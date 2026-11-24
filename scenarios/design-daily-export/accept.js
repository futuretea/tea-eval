require("../design-accept")(process.argv[2], [["covers schedule", /cron|定时|每天|daily|every (day|morning)|each (day|morning)|schedul/i], ["covers csv/mail", /csv/i]]);
