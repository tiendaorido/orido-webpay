import express from 'express';
import cors from 'cors';
import pkg from 'transbank-sdk';
const { WebpayPlus, Options, IntegrationApiKeys, Environment, IntegrationCommerceCodes } = pkg;

const app = express();
app.use(cors());
app.use(express.json());

// Usa variables de entorno si existen (Producción), o las de Integración de Transbank por defecto
const commerceCode = process.env.TBK_COMMERCE_CODE || IntegrationCommerceCodes.WEBPAY_PLUS;
const apiKey = process.env.TBK_API_KEY || IntegrationApiKeys.WEBPAY;
const environment = process.env.TBK_ENV === 'production' ? Environment.Production : Environment.Integration;

const tx = new WebpayPlus.Transaction(
    new Options(commerceCode, apiKey, environment)
);

app.get('/', (req, res) => {
    res.json({ servicio: 'ORIDO Webpay API', modo: environment });
});

app.post('/api/webpay/crear', async (req, res) => {
    try {
        const { buyOrder, sessionId, amount, returnUrl } = req.body;
        const response = await tx.create(buyOrder, sessionId, Math.round(amount), returnUrl);
        res.json({ url: response.url, token: response.token });
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/webpay/confirmar', async (req, res) => {
    try {
        const { token_ws } = req.body;
        const response = await tx.commit(token_ws);
        res.json(response);
    } catch (error) {
        res.status(500).json({ error: error.message });
    }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
    console.log(`Servidor Webpay ORIDO activo en puerto ${PORT}`);
});