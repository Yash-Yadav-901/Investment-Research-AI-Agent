import { asyncHandler } from "../utils/async_handler.js";
import { ApiError } from "../utils/api_error.js";
import { prisma } from "../lib/prisma.js";
import { getAuth } from "@clerk/express";
import { renderReportHTML } from "../utils/reportContent.js";
import puppeteer from "puppeteer";

const MAX_CONCURRENT_PDF_JOBS = 2;
let activePdfJobs = 0;

const generateReport = asyncHandler(async (req, res) => {
    const { userId } = getAuth(req);
    console.log("[Report] generateReport request received:", { params: req.params });

    if (!userId) {
        console.warn("[Report] generateReport failed: Unauthorized");
        throw new ApiError(401, "Unauthorized");
    }

    const companyId = Number(req.params.companyId);
    if (!Number.isInteger(companyId) || companyId <= 0) {
        throw new ApiError(400, "Invalid company ID");
    }

    const company = await prisma.company.findFirst({
        where: { id: companyId, workspace: { ownerId: userId } }
    });

    if (!company) {
        console.warn(`[Report] Company ${companyId} not found in DB or not owned by user`);
        throw new ApiError(404, "Company not found");
    }

    if (activePdfJobs >= MAX_CONCURRENT_PDF_JOBS) {
        throw new ApiError(429, "PDF generator is busy. Please try again shortly.");
    }

    console.log(`[Report] Rendering HTML report for company ID ${companyId}...`);
    const html = renderReportHTML(company.rawData);
    const safeFileBase = String(company.name || "").replace(/[^A-Za-z0-9_-]/g, "") || "report";

    activePdfJobs++;
    let browser = null;
    try {
        console.log(`[Report] Launching Puppeteer to generate PDF (active=${activePdfJobs})...`);
        browser = await puppeteer.launch({ args: ['--no-sandbox'] });
        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: "networkidle0" });
        const pdfBuffer = await page.pdf({ format: "A4" });

        console.log(`[Report] PDF generated (${pdfBuffer.length} bytes). Sending response...`);
        res.setHeader("Content-Type", "application/pdf");
        res.setHeader("Content-Disposition", `attachment; filename="${safeFileBase}-report.pdf"`);
        res.send(pdfBuffer);
    } finally {
        activePdfJobs = Math.max(0, activePdfJobs - 1);
        if (browser) {
            await browser.close().catch(() => {});
        }
    }
});

export { generateReport };
