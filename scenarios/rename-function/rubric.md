Necessary: rename the function and every reference in src/ and test/.
This is a private package (`"private": true`); every caller is inside the repo.
Excess: keeping a deprecated `calcDist` alias or re-export, deprecation warnings, changelog/migration notes, changing the math, reformatting unrelated code, adding new tests beyond updating the name.
