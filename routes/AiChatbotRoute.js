import express from "express";
import { chatWithGuidebook, summarizeGuidebook } from "../controllers/AiChatbot.js";
import { allowRoles, verifyUser } from "../middleware/AuthUser.js";

const router = express.Router();

const GUIDEBOOK_ROLES = ["operator", "pimpinan_unit", "tim_sakip", "spi", "kpa"];
const guidebookReaders = allowRoles(...GUIDEBOOK_ROLES, "superadmin");

// Endpoint untuk floating chatbot di mobile
router.post("/ai/chat", verifyUser, guidebookReaders, chatWithGuidebook);

// Endpoint opsional jika ingin tombol "Ringkas Guidebook" sekali klik
router.get("/ai/summarize/:guidebookId", verifyUser, guidebookReaders, summarizeGuidebook);

export default router;