const route = require("../dist/routes/admin/sessions/index.js");
console.log("Type:", typeof route);
console.log("Keys:", Object.keys(route));
if (route.default) {
    console.log("Default export type:", typeof route.default);
}
