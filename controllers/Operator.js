import Operators from "../models/OperatorModel.js";
import UnitKerjas from "../models/UnitKerjaModel.js";
import Pengajuans from "../models/PengajuanModel.js";
import bcrypt from 'bcryptjs';
import jwt from "jsonwebtoken";
import { Op } from "sequelize"; // <-- Tambahkan Op untuk pengecekan email saat update
import { verifyGoogleRecaptcha } from "../services/googleRecaptcha.js";

const accountRoles = new Set(["operator", "pimpinan_unit", "tim_sakip", "spi", "kpa", "superadmin"]);
const requiresUnit = role => role === "operator" || role === "pimpinan_unit";

// Helper: validasi kode unit kerja & kecocokan nama unit kerja
const normalisasi = (teks) => String(teks).trim().replace(/\s+/g, " ").toLowerCase();

const validasiUnitKerja = async (kode_unit_kerja, unit_kerja) => {
    const unit = await UnitKerjas.findOne({ where: { kode_unit_kerja } });

    if (!unit) {
        return {
            error: {
                status: 404,
                msg: `Unit kerja dengan kode ${kode_unit_kerja} tidak ditemukan di tabel unit kerja!`
            }
        };
    }

    if (unit_kerja && normalisasi(unit_kerja) !== normalisasi(unit.unit_kerja)) {
        return {
            error: {
                status: 400,
                msg: `Nama unit kerja tidak cocok! Kode unit kerja ${kode_unit_kerja} terdaftar sebagai "${unit.unit_kerja}", bukan "${unit_kerja}".`
            }
        };
    }

    return { unit };
};

// 1. Ambil semua data operator
export const getOperators = async (req, res) => {
    try {
        const response = await Operators.findAll({
            attributes: ["id", "email", "role", "nama_operator", "kode_unit_kerja"],
            include: [{
                model: UnitKerjas,
                attributes: ["kode_unit_kerja", "unit_kerja"]
            }],
            order: [['id', 'ASC']]
        });
        res.status(200).json(response);
    } catch (error) {
        res.status(500).json({ msg: "Gagal mengambil data operator: " + error.message });
    }
};

// 2. Ambil data operator berdasarkan ID
export const getOperatorById = async (req, res) => {
    try {
        const operator = await Operators.findOne({
            where: { id: req.params.id },
            attributes: ["id", "email", "role", "nama_operator", "kode_unit_kerja"],
            include: [{
                model: UnitKerjas,
                attributes: ["kode_unit_kerja", "unit_kerja"]
            }]
        });

        if (!operator) {
            return res.status(404).json({ msg: "Operator tidak ditemukan" });
        }

        res.status(200).json(operator);
    } catch (error) {
        res.status(500).json({ msg: error.message });
    }
};

// 3. Tambah operator baru (Hanya Superadmin)
export const createOperator = async (req, res) => {
    try {
        const { email, password, confPassword, role, kode_unit_kerja, unit_kerja, nama_operator } = req.body;

        if (!accountRoles.has(role)) return res.status(400).json({ msg: "Peran akun tidak valid." });

        if (password !== confPassword) {
            return res.status(400).json({ msg: "Password dan Konfirmasi Password tidak cocok!" });
        }

        // Cek duplikasi email saat create
        const existingEmail = await Operators.findOne({ where: { email } });
        if (existingEmail) {
            return res.status(400).json({ msg: "Email sudah digunakan oleh operator lain!" });
        }

        if (requiresUnit(role) && !kode_unit_kerja) {
            return res.status(400).json({ msg: "Operator Unit dan Pimpinan Unit wajib memilih Unit Kerja!" });
        }

        // Validasi kode unit kerja + ambil nama unit kerja otomatis
        let unitTerisi = null;
        if (kode_unit_kerja) {
            const hasil = await validasiUnitKerja(kode_unit_kerja, unit_kerja);
            if (hasil.error) {
                return res.status(hasil.error.status).json({ msg: hasil.error.msg });
            }
            unitTerisi = hasil.unit;
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        await Operators.create({
            email,
            password: hashedPassword,
            role,
            kode_unit_kerja: kode_unit_kerja || null,
            nama_operator
        });

        res.status(201).json({
            msg: "Operator berhasil ditambahkan",
            data: {
                nama_operator,
                email,
                role,
                kode_unit_kerja: kode_unit_kerja || null,
                unit_kerja: unitTerisi ? unitTerisi.unit_kerja : null
            }
        });
    } catch (error) {
        res.status(500).json({ msg: error.message });
    }
};

// 4. Update data operator (Hanya Superadmin atau akun sendiri)
export const updateOperator = async (req, res) => {
    try {
        const operator = await Operators.findOne({ where: { id: req.params.id } });
        if (!operator) {
            return res.status(404).json({ msg: "Operator tidak ditemukan" });
        }

        const { email, password, confPassword, role, kode_unit_kerja, unit_kerja, nama_operator } = req.body;

        const finalRole = role === undefined ? operator.role : role;
        if (!accountRoles.has(finalRole)) return res.status(400).json({ msg: "Peran akun tidak valid." });
        if (String(req.operatorId) === String(operator.id) && finalRole !== operator.role) {
            return res.status(400).json({ msg: "Anda tidak dapat mengubah peran akun yang sedang digunakan." });
        }
        const finalKodeUnit = kode_unit_kerja !== undefined ? kode_unit_kerja : operator.kode_unit_kerja;
        if (requiresUnit(finalRole) && !finalKodeUnit) {
            return res.status(400).json({ msg: "Operator dan Pimpinan Unit wajib memilih unit kerja." });
        }

        // PENGKONDISIAN CEK DUPLIKASI EMAIL SAAT UPDATE
        if (email && email !== operator.email) {
            const existingEmail = await Operators.findOne({ 
                where: { 
                    email: email, 
                    id: { [Op.ne]: req.params.id } // Kecualikan ID operator yang sedang diedit
                } 
            });
            if (existingEmail) {
                return res.status(400).json({ msg: "Email sudah digunakan oleh operator lain!" });
            }
        }

        let hashPassword = operator.password;
        if (password && password !== "") {
            if (password !== confPassword) {
                return res.status(400).json({ msg: "Password dan Konfirmasi Password tidak cocok!" });
            }
            hashPassword = await bcrypt.hash(password, 10);
        }



        // Validasi unit kerja bila kode diisi (atau nama dikirim untuk dicocokkan)
        let unitTerisi = null;
        if (finalKodeUnit) {
            const hasil = await validasiUnitKerja(finalKodeUnit, unit_kerja);
            if (hasil.error) {
                return res.status(hasil.error.status).json({ msg: hasil.error.msg });
            }
            unitTerisi = hasil.unit;
        }

        await Operators.update(
            {
                email: email || operator.email,
                password: hashPassword,
                role: finalRole,
                kode_unit_kerja: finalKodeUnit,
                nama_operator: nama_operator || operator.nama_operator
            },
            { where: { id: req.params.id } }
        );

        res.status(200).json({
            msg: "Data operator berhasil diupdate",
            data: {
                email: email || operator.email,
                nama_operator: nama_operator || operator.nama_operator,
                role: finalRole,
                kode_unit_kerja: finalKodeUnit,
                unit_kerja: unitTerisi ? unitTerisi.unit_kerja : null
            }
        });
    } catch (error) {
        res.status(500).json({ msg: error.message });
    }
};

// 5. Hapus operator (Hanya Superadmin)
export const deleteOperator = async (req, res) => {
    try {
        await Operators.sequelize.transaction(async transaction => {
            const operator = await Operators.findByPk(req.params.id, { transaction, lock: transaction.LOCK.UPDATE });
            if (!operator) throw Object.assign(new Error("Operator tidak ditemukan"), { status: 404 });
            if (String(req.operatorId) === String(operator.id)) {
                throw Object.assign(new Error("Anda tidak dapat menghapus akun yang sedang digunakan saat ini!"), { status: 400 });
            }
            const submission = await Pengajuans.findOne({
                where: { operator_id: operator.id }, attributes: ["pengajuan_id"],
                transaction, lock: transaction.LOCK.UPDATE,
            });
            if (submission) {
                throw Object.assign(new Error("Akun masih memiliki pengajuan dan tidak dapat dihapus."), { status: 409 });
            }
            await operator.destroy({ transaction });
        });
        res.status(200).json({ msg: "Operator berhasil dihapus" });
    } catch (error) {
        res.status(error.status || 500).json({ msg: error.message });
    }
};

const loginOperator = async (req, res) => {
    const { email, password } = req.body;

    const operator = await Operators.findOne({ where: { email } });
    if (!operator) {
        return res.status(404).json({ msg: "Akun dengan email tersebut tidak ditemukan!" });
    }

    const match = await bcrypt.compare(password, operator.password);
    if (!match) {
        return res.status(400).json({ msg: "Kata sandi salah!" });
    }

    req.session.operatorId = operator.id;

    const accessToken = jwt.sign(
        {
            id: operator.id,
            email: operator.email,
            role: operator.role,
            kode_unit_kerja: operator.kode_unit_kerja
        },
        process.env.ACCESS_TOKEN_SECRET,
        { expiresIn: '1d' }
    );

    return res.status(200).json({
        msg: "Login Berhasil",
        accessToken,
        data: {
            id: operator.id,
            nama_operator: operator.nama_operator,
            email: operator.email,
            role: operator.role,
            kode_unit_kerja: operator.kode_unit_kerja
        }
    });
};

// 6. Login Operator
export const Login = async (req, res) => {
    try {
        return await loginOperator(req, res);
    } catch (error) {
        return res.status(500).json({ msg: error.message });
    }
};

export const MobileCaptchaPage = (req, res) => {
    res.set("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
    const siteKey = process.env.GOOGLE_RECAPTCHA_SITE_KEY;
    if (!siteKey || !/^[A-Za-z0-9_-]+$/.test(siteKey)) {
        return res.status(503).type("html").send(
            "<!doctype html><html lang=\"id\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><body>CAPTCHA belum dikonfigurasi pada server.</body></html>"
        );
    }

    return res.type("html").send(`<!doctype html>
<html lang="id">
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; font-family: sans-serif; }
  </style>
  <script>
    function sendCaptchaMessage(type, token) {
      var message = type === "token" ? token : type;
      if (window.CaptchaToken) {
        CaptchaToken.postMessage(message);
      }
      if (window.parent !== window) {
        var webMessage = type === "token" ? "recaptcha:token:" + token : "recaptcha:" + type;
        window.parent.postMessage(webMessage, "*");
      }
    }
    function onRecaptchaLoaded() {
      grecaptcha.render("captcha-widget", {
        sitekey: "${siteKey}",
        size: "compact",
        callback: function(token) { sendCaptchaMessage("token", token); },
        "expired-callback": function() { sendCaptchaMessage("expired"); },
        "error-callback": function() { sendCaptchaMessage("error"); }
      });
      sendCaptchaMessage("ready");
    }
  </script>
  <script src="https://www.google.com/recaptcha/api.js?onload=onRecaptchaLoaded&render=explicit" async defer></script>
</head>
<body><div id="captcha-widget"></div></body>
</html>`);
};

export const MobileLogin = async (req, res) => {
    const captchaToken = req.body?.captchaToken;
    if (typeof captchaToken !== "string" || captchaToken.trim() === "") {
        return res.status(400).json({ msg: "Verifikasi CAPTCHA diperlukan." });
    }

    const secretKey = process.env.GOOGLE_RECAPTCHA_SECRET_KEY;
    if (!secretKey) {
        return res.status(503).json({ msg: "CAPTCHA belum dikonfigurasi pada server." });
    }

    try {
        const verification = await verifyGoogleRecaptcha(captchaToken, secretKey);
        if (!verification.success) {
            console.warn("Google reCAPTCHA rejected token:", verification.errorCodes);

            if (
                verification.errorCodes.includes("invalid-input-secret") ||
                verification.errorCodes.includes("missing-input-secret")
            ) {
                return res.status(503).json({
                    msg: "Secret key CAPTCHA tidak valid. Periksa konfigurasi GOOGLE_RECAPTCHA_SECRET_KEY.",
                });
            }

            if (
                verification.errorCodes.includes("timeout-or-duplicate")
            ) {
                return res.status(400).json({
                    msg: "CAPTCHA kedaluwarsa atau sudah digunakan. Muat ulang CAPTCHA lalu coba lagi.",
                });
            }

            if (
                verification.errorCodes.includes("invalid-input-response") ||
                verification.errorCodes.includes("missing-input-response")
            ) {
                return res.status(400).json({
                    msg: "Google menolak token CAPTCHA. Pastikan site key dan secret key berasal dari konfigurasi reCAPTCHA yang sama, lalu muat ulang CAPTCHA.",
                });
            }

            return res.status(400).json({
                msg: "Verifikasi CAPTCHA gagal. Coba muat ulang CAPTCHA.",
            });
        }
    } catch (error) {
        console.error("Google reCAPTCHA verification failed:", error);
        return res.status(502).json({ msg: "Layanan CAPTCHA tidak dapat dihubungi." });
    }

    try {
        return await loginOperator(req, res);
    } catch (error) {
        return res.status(500).json({ msg: error.message });
    }
};

// 7. Cek User yang Sedang Login
export const Me = async (req, res) => {
    try {
        const operator = await Operators.findOne({
            where: { id: req.operatorId },
            attributes: ["id", "nama_operator", "email", "role", "kode_unit_kerja"],
            include: [{
                model: UnitKerjas,
                attributes: ["kode_unit_kerja", "unit_kerja"]
            }]
        });

        if (!operator) {
            return res.status(404).json({ msg: "User tidak ditemukan" });
        }

        res.status(200).json(operator);
    } catch (error) {
        res.status(500).json({ msg: error.message });
    }
};

// 8. Logout Operator
export const Logout = (req, res) => {
    req.session.destroy((err) => {
        if (err) {
            return res.status(400).json({ msg: "Tidak dapat melakukan logout" });
        }
        res.status(200).json({ msg: "Berhasil keluar dari akun (Logout)" });
    });
};