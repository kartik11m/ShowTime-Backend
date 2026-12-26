import { verifyTicket } from '../controllers/ticketController.js';
import express from "express";
import {getRefundReport} from '../controllers/refundReport.js'
import {retryRefund} from '../controllers/cancellation.js'
import {getCollections} from '../controllers/adminController.js'
import {preview,changeScreening} from '../controllers/screening.js'
import { protectAdmin } from "../middleware/auth.js";
import { getAllBookings, getAllShows, getDashboardData, isAdmin } from "../controllers/adminController.js";

const adminRouter = express.Router();

adminRouter.post('/ticket', protectAdmin, verifyTicket);
adminRouter.get('/is-admin', protectAdmin, isAdmin);
adminRouter.get('/dashboard', protectAdmin, getDashboardData);
adminRouter.get('/refunds', protectAdmin, getRefundReport);
adminRouter.get('/collections',protectAdmin,getCollections)
adminRouter.post('/refunds/:id/retry',protectAdmin,retryRefund)
adminRouter.get('/all-shows', protectAdmin, getAllShows);
adminRouter.get('/screenings/:id',protectAdmin,preview)
adminRouter.patch('/screenings/:id',protectAdmin,changeScreening)
adminRouter.get('/all-bookings', protectAdmin, getAllBookings);

export default adminRouter;
