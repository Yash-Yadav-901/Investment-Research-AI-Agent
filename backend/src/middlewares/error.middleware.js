import { ApiError } from "../utils/api_error.js";

const errorHandler = (err, req, res, next) => {
    console.error(`❌ [ERROR] ${req.method} ${req.originalUrl}:`, {
        message: err.message,
        statusCode: err.statusCode || 500,
        errors: err.errors || [],
        stack: err.stack || ""
    });

    const isAppError = err instanceof ApiError;
    const statusCode = isAppError && err.statusCode ? err.statusCode : 500;
    const hideDetails = !isAppError || statusCode >= 500;

    return res.status(statusCode).json({
        statusCode,
        data: null,
        success: false,
        message: hideDetails ? "Something went wrong" : (err.message || "Request failed"),
        errors: hideDetails ? [] : (err.errors || []),
    });
};


export { errorHandler };