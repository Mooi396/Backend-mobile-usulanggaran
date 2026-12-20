import test from "node:test";
import assert from "node:assert/strict";
import { MobileCaptchaPage, MobileLogin } from "../controllers/Operator.js";
import { verifyGoogleRecaptcha } from "../services/googleRecaptcha.js";

const createResponse = () => {
    const response = {
        statusCode: null,
        body: null,
        status(statusCode) {
            this.statusCode = statusCode;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };
    return response;
};

test("halaman CAPTCHA menampilkan widget Google v2 untuk site key server", () => {
    const previousSiteKey = process.env.GOOGLE_RECAPTCHA_SITE_KEY;
    process.env.GOOGLE_RECAPTCHA_SITE_KEY = "test-site-key";
    const response = {
        headers: {},
        set(name, value) {
            this.headers[name] = value;
            return this;
        },
        body: null,
        type() {
            return this;
        },
        send(body) {
            this.body = body;
            return this;
        }
    };

    try {
        MobileCaptchaPage({}, response);
    } finally {
        if (previousSiteKey === undefined) {
            delete process.env.GOOGLE_RECAPTCHA_SITE_KEY;
        } else {
            process.env.GOOGLE_RECAPTCHA_SITE_KEY = previousSiteKey;
        }
    }

    assert.equal(
        response.headers["Cache-Control"],
        "no-store, no-cache, must-revalidate, proxy-revalidate"
    );
    assert.match(response.body, /google\.com\/recaptcha\/api\.js/);
    assert.match(response.body, /sitekey: "test-site-key"/);
    assert.match(response.body, /size: "compact"/);
});

test("mobile login menolak permintaan tanpa token sebelum autentikasi", async () => {
    const response = createResponse();
    await MobileLogin({ body: {} }, response);

    assert.equal(response.statusCode, 400);
    assert.equal(response.body.msg, "Verifikasi CAPTCHA diperlukan.");
});

test("mobile login menolak token yang tidak disetujui Google", async () => {
    const previousSecret = process.env.GOOGLE_RECAPTCHA_SECRET_KEY;
    const previousFetch = globalThis.fetch;
    process.env.GOOGLE_RECAPTCHA_SECRET_KEY = "test-secret";
    globalThis.fetch = async () => ({
        ok: true,
        async json() {
            return {
                success: false,
                "error-codes": ["invalid-input-response"],
            };
        }
    });
    const response = createResponse();

    try {
        await MobileLogin(
            { body: { captchaToken: "invalid-token" } },
            response
        );
    } finally {
        if (previousSecret === undefined) {
            delete process.env.GOOGLE_RECAPTCHA_SECRET_KEY;
        } else {
            process.env.GOOGLE_RECAPTCHA_SECRET_KEY = previousSecret;
        }
        globalThis.fetch = previousFetch;
    }

    assert.equal(response.statusCode, 400);
    assert.equal(
        response.body.msg,
        "Google menolak token CAPTCHA. Pastikan site key dan secret key berasal dari konfigurasi reCAPTCHA yang sama, lalu muat ulang CAPTCHA."
    );
});

test("mobile login memberi petunjuk jika secret CAPTCHA ditolak Google", async () => {
    const previousSecret = process.env.GOOGLE_RECAPTCHA_SECRET_KEY;
    const previousFetch = globalThis.fetch;
    process.env.GOOGLE_RECAPTCHA_SECRET_KEY = "test-secret";
    globalThis.fetch = async () => ({
        ok: true,
        async json() {
            return {
                success: false,
                "error-codes": ["invalid-input-secret"],
            };
        }
    });
    const response = createResponse();

    try {
        await MobileLogin(
            { body: { captchaToken: "captcha-token" } },
            response
        );
    } finally {
        if (previousSecret === undefined) {
            delete process.env.GOOGLE_RECAPTCHA_SECRET_KEY;
        } else {
            process.env.GOOGLE_RECAPTCHA_SECRET_KEY = previousSecret;
        }
        globalThis.fetch = previousFetch;
    }

    assert.equal(response.statusCode, 503);
    assert.equal(
        response.body.msg,
        "Secret key CAPTCHA tidak valid. Periksa konfigurasi GOOGLE_RECAPTCHA_SECRET_KEY."
    );
});

test("mobile login gagal tertutup jika secret belum dikonfigurasi", async () => {
    const previousSecret = process.env.GOOGLE_RECAPTCHA_SECRET_KEY;
    delete process.env.GOOGLE_RECAPTCHA_SECRET_KEY;
    const response = createResponse();

    try {
        await MobileLogin({ body: { captchaToken: "captcha-token" } }, response);
    } finally {
        if (previousSecret === undefined) {
            delete process.env.GOOGLE_RECAPTCHA_SECRET_KEY;
        } else {
            process.env.GOOGLE_RECAPTCHA_SECRET_KEY = previousSecret;
        }
    }

    assert.equal(response.statusCode, 503);
    assert.equal(response.body.msg, "CAPTCHA belum dikonfigurasi pada server.");
});

test("Google reCAPTCHA token diverifikasi melalui Siteverify", async () => {
    let request;
    const verification = await verifyGoogleRecaptcha(
        "captcha-token",
        "server-secret",
        async (url, options) => {
            request = { url, options };
            return {
                ok: true,
                async json() {
                    return { success: true };
                }
            };
        }
    );

    assert.deepEqual(verification, { success: true, errorCodes: [] });
    assert.equal(
        request.url,
        "https://www.google.com/recaptcha/api/siteverify"
    );
    assert.equal(request.options.method, "POST");
    assert.equal(
        request.options.body.toString(),
        "secret=server-secret&response=captcha-token"
    );
});

test("kode penolakan Google diteruskan tanpa data sensitif", async () => {
    const verification = await verifyGoogleRecaptcha(
        "invalid-token",
        "server-secret",
        async () => ({
            ok: true,
            async json() {
                return {
                    success: false,
                    "error-codes": ["invalid-input-response", null, 4],
                };
            }
        })
    );

    assert.deepEqual(verification, {
        success: false,
        errorCodes: ["invalid-input-response"],
    });
});

test("kegagalan layanan Google ditampilkan sebagai error", async () => {
    await assert.rejects(
        verifyGoogleRecaptcha("captcha-token", "server-secret", async () => ({
            ok: false,
            status: 503
        })),
        /HTTP 503/
    );
});
