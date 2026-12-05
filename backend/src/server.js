import "dotenv/config";
import { app } from "./app.js";
import { checkConfiguredModelsAtStartup } from "./config/models.js";
import { cleanupOrphanThreads } from "./services/analysisMultiAgent.js";
import { runStartupSourceCheck } from "./services/sourceCheck.js";

const port = process.env.PORT || 8000;


app.listen(port, ()=>{
    console.log(`Server is running on port ${port}`);
    checkConfiguredModelsAtStartup();
    cleanupOrphanThreads();
    if (process.env.CHECK_SOURCES_ON_START === "true") {
        runStartupSourceCheck();
    }
    setInterval(() => {
        cleanupOrphanThreads();
    }, 60 * 60 * 1000).unref();
});
