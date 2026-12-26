import express from 'express';
import {cancelBooking} from '../controllers/cancellation.js'
import { createBooking, getOccupiedSeats } from '../controllers/bookingController.js';

const bookingRouter = express.Router();

bookingRouter.post('/create', createBooking);
bookingRouter.post('/:id/cancel',cancelBooking);
bookingRouter.post('/seats/:showId', getOccupiedSeats);

export default bookingRouter;
