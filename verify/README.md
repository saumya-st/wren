# wren-verify

Check that a webhook really came from [Wren](https://github.com/saumya-st/wren), in one call. No dependencies.

```js
import { verifyWebhook } from 'wren-verify'

// Express: keep the raw body, because re-serialised JSON no longer matches the signature.
app.post('/webhooks', express.raw({ type: 'application/json' }), (req, res) => {
  try {
    const event = verifyWebhook(process.env.WREN_SECRET, req.headers, req.body)
    // event.type, event.data; use req.headers['webhook-id'] to ignore duplicates
    res.sendStatus(204)
  } catch {
    res.sendStatus(400)
  }
})
```

It checks the HMAC-SHA256 signature in constant time, accepts any of several signatures during secret rotation, and rejects timestamps more than five minutes away from now so captured requests cannot be replayed later. Signatures follow the [Standard Webhooks](https://www.standardwebhooks.com/) format.
