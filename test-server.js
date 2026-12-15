const express = require('express');
const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const PRICE_ID = 'pri_01m9w1tgpm3ebz01btz72jb0bw';

// Rruga per te krijuar dritaren e pageses (Checkout)
app.post('/create-checkout', async (req, res) => {
    try {
        console.log("Po krijohet kërkesa për pagesë...");
        res.json({
            success: true,
            message: "Gati për checkout me Paddle",
            priceId: PRICE_ID
        });
    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.get('/test-payment', (req, res) => {
    res.send('Serveri i testimit per Paddle eshte LIVE dhe kodi i cmimit eshte ngarkuar!');
});

app.listen(PORT, () => {
    console.log('Serveri i testimit po punon ne porten ' + PORT);
});
