const express = require('express');
const path = require('path');
const app = express();
app.use(express.json());
app.use(express.static('public'));

const PORT = process.env.PORT || 3000;

// Shfaq faqen e checkout-it ne adresen kryesore
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'public', 'checkout.html'));
});

app.get('/test-payment', (req, res) => {
    res.send('Serveri i testimit per Paddle eshte LIVE!');
});

app.listen(PORT, () => {
    console.log('Serveri i testimit po punon ne porten ' + PORT);
});
