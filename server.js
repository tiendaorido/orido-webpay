import express from 'express';
import cors from 'cors';
import crypto from 'crypto';

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Variables de entorno en Render
const FLOW_API_KEY = process.env.FLOW_API_KEY;
const FLOW_SECRET_KEY = process.env.FLOW_SECRET_KEY;
const FLOW_API_URL = process.env.FLOW_ENV === 'production'
    ? 'https://www.flow.cl/api'
    : 'https://sandbox.flow.cl/api';

// Función oficial de firma HMAC-SHA256 exigida por Flow.cl
function firmarParametrosFlow(params, secretKey) {
    const keys = Object.keys(params).sort();
    let cadena = '';
    for (const key of keys) {
        cadena += key + params[key];
    }
    return crypto.createHmac('sha256', secretKey).update(cadena).digest('hex');
}

app.get('/', (req, res) => {
    res.json({ servicio: 'ORIDO Flow API', ambiente: FLOW_API_URL });
});

// 1. Crear orden de pago en Flow
app.post('/api/flow/crear', async (req, res) => {
    try {
        const { commerceOrder, subject, amount, email, frontendReturnUrl } = req.body;

        // URL pública de este mismo servidor en Render
        const backendBaseUrl = `${req.protocol}://${req.get('host')}`;
        const urlReturnBridge = `${backendBaseUrl}/api/flow/retorno?destino=${encodeURIComponent(frontendReturnUrl)}`;

        const params = {
            apiKey: FLOW_API_KEY,
            commerceOrder: commerceOrder,
            subject: subject,
            currency: 'CLP',
            amount: Math.round(amount),
            email: email,
            paymentMethod: 1, // 1 = Webpay (o 9 para mostrar todos los medios de Flow)
            urlConfirmation: `${backendBaseUrl}/api/flow/webhook`,
            urlReturn: urlReturnBridge
        };

        params.s = firmarParametrosFlow(params, FLOW_SECRET_KEY);

        const bodyForm = new URLSearchParams(params);
        const respuesta = await fetch(`${FLOW_API_URL}/payment/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: bodyForm.toString()
        });

        const data = await respuesta.json();
        if (!respuesta.ok || !data.url) {
            return res.status(400).json({ error: data.message || 'Error al crear orden en Flow' });
        }

        // Flow entrega url y token; el cliente debe ser redirigido a url + "?token=" + token
        res.json({ redirectUrl: `${data.url}?token=${data.token}`, token: data.token });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

// 2. Puente de retorno (Flow envía POST con "token" -> redirige vía GET a Netlify)
app.post('/api/flow/retorno', (req, res) => {
    const token = req.body.token || '';
    const destino = req.query.destino || 'https://tu-sitio.netlify.app/cuenta.html';
    res.redirect(302, `${destino}?token_flow=${encodeURIComponent(token)}`);
});

// Webhook opcional de confirmación asíncrona exigido por Flow
app.post('/api/flow/webhook', (req, res) => {
    res.status(200).send('OK');
});

// 3. Consultar estado real del pago desde cuenta.html
app.post('/api/flow/confirmar', async (req, res) => {
    try {
        const { token } = req.body;
        const params = {
            apiKey: FLOW_API_KEY,
            token: token
        };
        params.s = firmarParametrosFlow(params, FLOW_SECRET_KEY);

        const query = new URLSearchParams(params).toString();
        const respuesta = await fetch(`${FLOW_API_URL}/payment/getStatus?${query}`);
        const data = await respuesta.json();

        if (!respuesta.ok) {
            return res.status(400).json({ error: data.message || 'No se pudo verificar el estado en Flow' });
        }

        // En Flow: status 2 = Pagada
        res.json(data);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
    console.log(`Servidor Flow ORIDO activo en puerto ${PORT}`);
});
