import { clerkClient } from "@clerk/express";
import Booking from "../models/Booking.js"
import Show from "../models/Show.js";
import User from "../models/User.js";
import {loadRefundReport} from './refundReport.js'

// API to check if user is admin
export const isAdmin = async (req, res) => {
    try {
        const { userId } = req.auth();
        const user = await clerkClient.users.getUser(userId);
        res.json({ success: true, isAdmin: user.privateMetadata.role === 'admin' });
        } catch (error) {
            res.json({ success: false, isAdmin: false, message: error.message });
        }
}

const grossCents={$round:[{$multiply:['$amount',100]},0]}
const deductions={$max:[{$ifNull:['$refundedCents',0]},{$ifNull:['$cancelCents',0]}]}
const paidStages=[
    {$match:{isPaid:true,refundedAt:null}},
    {$set:{netCents:{$subtract:[grossCents,deductions]}}},
    {$set:{amount:{$divide:['$netCents',100]},active:{$cond:['$cancelledAt',0,1]},
        bookedSeats:{$cond:['$cancelledAt',[],'$bookedSeats']}}}
]
const byShow={$group:{_id:'$show',income:{$sum:'$netCents'}}}

export function movieCollections(shows,sales){
    const byId=new Map()
    for(const sale of sales){
        const id=String(sale._id.show ?? sale._id)
        if(!byId.has(id)) byId.set(id,[])
        byId.get(id).push({day:sale._id.day,gross:sale.gross,tickets:sale.tickets,
            refunds:sale.refunds,pending:sale.pending})
    }
    const films=new Map()
    for(const show of shows){
        const movie=show.movie
        if(!movie) continue
        const id=String(movie._id)
        if(!films.has(id)) films.set(id,{id,title:movie.title,poster:movie.poster_path,backdrop:movie.backdrop_path,
            gross:0,tickets:0,refunds:0,pending:0,net:0,shows:[]})
        const film=films.get(id)
        const days=byId.get(String(show._id)) || []
        const row={id:String(show._id),time:show.showDateTime,days,gross:0,tickets:0,refunds:0,pending:0}
        for(const sale of days){
            for(const key of ['gross','tickets','refunds','pending']) row[key]+=sale[key]??0
        }
        row.net=row.gross-row.refunds-row.pending
        for(const key of ['gross','tickets','refunds','pending','net']) film[key]+=row[key]
        film.shows.push(row)
    }
    return [...films.values()]
}

export async function getCollections(req,res){
    try{
        const timezone=new Intl.DateTimeFormat('en',{timeZone:req.query?.timezone || 'UTC'}).resolvedOptions().timeZone
        const [shows,sales]=await Promise.all([
            Show.find().select('movie showDateTime').populate('movie','title poster_path backdrop_path').sort({showDateTime:-1}).lean(),
            Booking.aggregate([
                // A fully refunded checkout is no longer paid, but still contributes to gross.
                {$match:{$or:[{isPaid:true},{refundedAt:{$ne:null}}]}},
                {$set:{gross:grossCents,refunds:{$cond:['$refundedAt',grossCents,{$ifNull:['$refundedCents',0]}]}}},
                {$group:{_id:{show:'$show',day:{$dateToString:{date:'$createdAt',format:'%Y-%m-%d',timezone}}},
                    gross:{$sum:'$gross'},refunds:{$sum:'$refunds'},
                    pending:{$sum:{$cond:['$refundedAt',0,{$subtract:[deductions,'$refunds']}]}},
                    tickets:{$sum:{$cond:[{$or:['$cancelledAt','$refundedAt']},0,{$size:{$ifNull:['$bookedSeats',[]]}}]}}
                }}
            ])
        ])
        res.set('Cache-Control','no-store').json({success:true,films:movieCollections(shows,sales)})
    }catch{
        res.status(500).json({success:false})
    }
}

export function withIncome(shows,totals){
    const income=new Map(totals.map(row=>[String(row._id),row.income]))
    const movies=new Map()
    for(const show of shows){
        const id=show.movie?._id
        movies.set(id,(movies.get(id)||0)+(income.get(String(show._id))||0))
    }
    return shows.map(show=>({...show,showIncome:(income.get(String(show._id))||0)/100,
        movieIncome:show.movie?movies.get(show.movie._id)/100:null}))
}

function screenings(){
    return Show.find().select('movie showDateTime showPrice occupiedSeats cancelledAt __v')
        .populate('movie','title poster_path').sort({showDateTime:1}).lean()
}

// API to get dashboard data
export const getDashboardData = async (req,res) =>{
    try{
        const timezone = new Intl.DateTimeFormat('en', {
            timeZone: req.query.timezone || 'UTC'
        }).resolvedOptions().timeZone;
        const [report] = await Booking.aggregate([
            ...paidStages,
            {$facet: {
                byShow:[byShow],
                totals: [{$group: {_id:null, count:{$sum:'$active'}, revenue:{$sum:'$amount'}}}],
                daily: [
                    {$match:{createdAt:{$gte:new Date(Date.now()-31*86400000)}}},
                    {$group:{
                        _id:{$dateToString:{date:'$createdAt',format:'%Y-%m-%d',timezone}},
                        revenue:{$sum:'$amount'}, bookings:{$sum:'$active'},
                        seats:{$sum:{$size:{$ifNull:['$bookedSeats',[]]}}}
                    }}
                ],
                latest: [
                    {$match:{cancelledAt:null}},
                    {$sort:{createdAt:-1}}, {$limit:4},
                    {$project:{show:1,createdAt:1,amount:1,seats:{$size:{$ifNull:['$bookedSeats',[]]}}}}
                ]
            }}
        ]);
        await Booking.populate(report.latest,{path:'show',select:'movie',populate:{path:'movie',select:'title'}});
        const activeShows = withIncome(await screenings(),report.byShow).filter(s=>!s.cancelledAt && s.showDateTime>=new Date());
        const [totalUser,refunds]=await Promise.all([User.countDocuments(),loadRefundReport()]);

        const dashboardData = {
            refunds:refunds.totals,
            totalBookings: report.totals[0]?.count ?? 0,
            totalRevenue: report.totals[0]?.revenue ?? 0,
            daily: report.daily,
            latest: report.latest,
            activeShows,
            totalUser,
        }

        res.json({success: true, dashboardData})
    }catch(error){
        console.error(error);
        res.json({success: false, message: error.message})
    }
}

// API to get all shows
export const getAllShows = async (req, res)=>{
    try{
        const [all,totals]=await Promise.all([screenings(),Booking.aggregate([...paidStages,byShow])])
        const shows=withIncome(all,totals)
        res.json({success: true, shows})
    }catch(error){
        console.error(error);
        res.json({success:false, message:error.message})
    }
}

// API to get all bookings
export const getAllBookings = async (req,res) =>{
    try{
        const bookings = await Booking.find({}).populate('user').populate({
            path: "show",
            populate: {path : "movie"},
        }).sort({createdAt : -1})
        res.json({success: true , bookings})
    }catch(error){
        console.error(error);
        res.json({success: false, message: error.message})
    }
}
