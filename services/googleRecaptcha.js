export async function verifyGoogleRecaptcha(token, secretKey, fetchImpl = fetch) {
    const response = await fetchImpl(
        "https://www.google.com/recaptcha/api/siteverify",
        {
            method: "POST",
            headers: {
                "Content-Type": "application/x-www-form-urlencoded",
            },
            body: new URLSearchParams({
                secret: secretKey,
                response: token,
            }),
        }
    );

    if (!response.ok) {
        throw new Error(`Google reCAPTCHA returned HTTP ${response.status}`);
    }

    const result = await response.json();
    return {
        success: result.success === true,
        errorCodes: Array.isArray(result["error-codes"])
            ? result["error-codes"].filter((code) => typeof code === "string")
            : [],
    };
}
