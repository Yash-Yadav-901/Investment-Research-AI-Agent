import "dotenv/config";
import { app } from "./app.js";
import { checkConfiguredModelsAtStartup } from "./config/models.js";

const port = process.env.PORT || 8000;


app.listen(port, ()=>{
    console.log(`Server is running on port ${port}`);
    checkConfiguredModelsAtStartup();
});
