import { Router } from "express";
import { chatWithReport } from "../controllers/chat.controller.js";

const chatRouter = Router();

chatRouter.route("/").post(chatWithReport);

export default chatRouter;
