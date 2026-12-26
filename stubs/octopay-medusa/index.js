"use strict"
// Placeholder: the card payment plugin is not distributed with this repository.
const unavailable = () => { throw new Error("The card payment plugin is not included in this repository") }
exports.completeBoundCart = async () => unavailable()
exports.OctoPayClient = class OctoPayClient { constructor() { unavailable() } }
exports.closeMainTransfer = async () => unavailable()
