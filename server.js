import express from 'express';
import cors from 'cors';
import crypto from 'crypto';

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 1. CORS estricto: agrega aquí tu dominio exacto de Netlify y tu dominio .cl cuando lo conectes
const ORIGENES_PERMITIDOS = [
    'https://orido.netlify.app',
    'http://localhost:5500',
    'http://127.0.0.1:5500'
    // Ejemplo Netlify: 'https://tu-sitio-orido.netlify.app'
];

app.use(cors({
    origin: (origin, callback) => {
        if (!origin || ORIGENES_PERMITIDOS.includes(origin) || origin.endsWith('.netlify.app')) {
            callback(null, true);
        } else {
            callback(new Error('Origen bloqueado por seguridad CORS de ORIDO'));
        }
    }
}));

// 2. Credenciales de Flow desde Variables de Entorno en Render
const FLOW_API_KEY = process.env.FLOW_API_KEY || '';
const FLOW_SECRET_KEY = process.env.FLOW_SECRET_KEY || '';
const FLOW_API_URL = process.env.FLOW_ENV === 'production'
    ? 'https://www.flow.cl/api'
    : 'https://sandbox.flow.cl/api';
const rawServerUrl = (process.env.PUBLIC_SERVER_URL || 'https://orido-webpay.onrender.com').trim().replace(/\/+$/, '');
const PUBLIC_SERVER_URL = rawServerUrl.startsWith('http') ? rawServerUrl : `https://${rawServerUrl}`;

// Firma HMAC-SHA256 exigida por la API de Flow.cl
function firmarParametrosFlow(params) {
    const llavesOrdenadas = Object.keys(params).sort();
    const cadena = llavesOrdenadas.map(k => `${k}${params[k]}`).join('');
    return crypto.createHmac('sha256', FLOW_SECRET_KEY).update(cadena).digest('hex');
}

// 3. Verificación antifraude de precios en tiempo real contra Firestore
async function calcularTotalRealFirestore(items) {
    if (!Array.isArray(items) || items.length === 0) {
        throw new Error('La orden no contiene productos.');
    }

    let subtotalReal = 0;
    let cantidadTotal = 0;

    for (const item of items) {
        if (!item.id) throw new Error('Producto sin identificador.');
        const urlDoc = `https://firestore.googleapis.com/v1/projects/orido-e274a/databases/(default)/documents/productos/${encodeURIComponent(item.id)}`;
        const resp = await fetch(urlDoc);
        if (!resp.ok) throw new Error(`El producto ${item.id} no existe en el catálogo.`);

        const docData = await resp.json();
        const campoPrecio = docData.fields?.precio;
        const precioReal = Number(campoPrecio?.integerValue || campoPrecio?.doubleValue || 0);
        const cantidad = Math.max(1, Math.floor(Number(item.cantidad) || 1));

        if (precioReal <= 0) throw new Error(`Precio inválido en catálogo para ${item.id}.`);

        subtotalReal += precioReal * cantidad;
        cantidadTotal += cantidad;
    }

    // Regla comercial ORIDO: envío gratis >= $29.990
    const esEnvioGratis = subtotalReal >= 29990;
    const envioReal = esEnvioGratis ? 0 : 3500;
    return subtotalReal + envioReal;
}

app.get('/', (req, res) => {
    res.json({
        servicio: 'ORIDO Flow API',
        entorno: process.env.FLOW_ENV === 'production' ? 'production' : 'sandbox',
        seguridad: 'CORS + Firestore Price Verification Activos'
    });
});

// 4. Crear orden de pago en Flow (con monto recalculado en el servidor)
app.post('/api/flow/crear', async (req, res) => {
    try {
        if (!FLOW_API_KEY || !FLOW_SECRET_KEY) {
            throw new Error('Faltan configurar FLOW_API_KEY y FLOW_SECRET_KEY en Render.');
        }

        const { commerceOrder, subject, email, frontendReturnUrl, items } = req.body;
        const montoVerificado = await calcularTotalRealFirestore(items);

        // Flow redirige por POST al backend y nosotros redirigimos por GET al frontend con ?token_flow=
        const urlRetornoPuente = `${PUBLIC_SERVER_URL}/api/flow/retorno?redirect=${encodeURIComponent(frontendReturnUrl)}`;

        const params = {
            apiKey: FLOW_API_KEY,
            commerceOrder: String(commerceOrder),
            subject: String(subject || `Compra ORIDO ${commerceOrder}`),
            currency: 'CLP',
            amount: Math.round(montoVerificado),
            email: String(email),
            urlConfirmation: `${PUBLIC_SERVER_URL}/api/flow/webhook`,
            urlReturn: urlRetornoPuente
        };

        params.s = firmarParametrosFlow(params);

        const respuestaFlow = await fetch(`${FLOW_API_URL}/payment/create`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams(params).toString()
        });

        const data = await respuestaFlow.json();
        if (!respuestaFlow.ok || !data.url || !data.token) {
            throw new Error(data.message || 'Flow rechazó la creación de la orden.');
        }

        res.json({
            redirectUrl: `${data.url}?token=${data.token}`,
            token: data.token,
            amountVerificado: montoVerificado
        });
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

// Puente de retorno desde Flow (POST) hacia cuenta.html (GET)
app.post('/api/flow/retorno', (req, res) => {
    const token = req.body?.token || req.query?.token || '';
    const destino = req.query?.redirect || 'https://orido.cl/cuenta.html';
    const separador = destino.includes('?') ? '&' : '?';
    res.redirect(302, `${destino}${separador}token_flow=${encodeURIComponent(token)}`);
});

// Webhook opcional de confirmación asíncrona de Flow
app.post('/api/flow/webhook', (req, res) => {
    res.status(200).send('OK');
});

// 5. Confirmar estado real del pago en Flow antes de guardar el pedido
app.post('/api/flow/confirmar', async (req, res) => {
    try {
        const { token } = req.body;
        if (!token) throw new Error('Token de Flow no proporcionado.');

        const params = {
            apiKey: FLOW_API_KEY,
            token: String(token)
        };
        params.s = firmarParametrosFlow(params);

        const queryStr = new URLSearchParams(params).toString();
        const respuestaFlow = await fetch(`${FLOW_API_URL}/payment/getStatus?${queryStr}`);
        const data = await respuestaFlow.json();

        if (!respuestaFlow.ok) {
            throw new Error(data.message || 'No se pudo verificar el estado en Flow.');
        }

        res.json(data);
    } catch (error) {
        res.status(400).json({ error: error.message });
    }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
    console.log(`Servidor Flow ORIDO blindado activo en puerto ${PORT}`);
});
