import axios from "axios"
import Movie from "../models/Movie.js";
import Show from "../models/Show.js";
import {inngest} from "../inngest/index.js"
import mongoose from "mongoose";

async function tmdb(path){
    const options={timeout:3500,headers:{Authorization:'Bearer '+process.env.TMDB_API_KEY}}
    try{
        return await axios.get('https://api.tmdb.org/3/movie/'+path,options)
    }catch{
        return axios.get('https://api.themoviedb.org/3/movie/'+path,options)
    }
}

export const getNowPlayingMovies = async (req,res) =>{
    try{
        const {data}=await tmdb('now_playing')
        if(data.results?.length) return res.json({success:true,movies:data.results})
    }catch{ /* Saved movies can still be scheduled offline. */ }
    try{
        const saved=await Movie.find().select('title poster_path vote_average release_date')
            .sort({release_date:-1}).limit(100).lean()
        res.json({success:true,saved:true,movies:saved.map(m=>({...m,id:m._id}))})
    }catch{
        res.json({success:false,message:'Movie catalog unavailable'})
    }
}

// API to add a new show to the database
export const addShow = async(req,res)=>{
    try{
        const {movieId ,showsInput, showPrice} = req.body;

        let movie = await Movie.findById(movieId);

        if(!movie){
            // Fetch movie details and credits from TMDB API.
            const [movieDetailsResponse,movieCreditsResponse] = await Promise.all([
                tmdb(movieId), tmdb(movieId+"/credits")
            ]);

            const movieApiData = movieDetailsResponse.data;
            const movieCreditsData = movieCreditsResponse.data;

            const movieDetails = {
                _id:movieId,
                title: movieApiData.title,
                overview: movieApiData.overview,
                poster_path: movieApiData.poster_path,
                backdrop_path: movieApiData.backdrop_path,
                genres: movieApiData.genres,
                casts: movieCreditsData.cast,
                release_date: movieApiData.release_date,
                original_language:movieApiData.original_language,
                tagline:movieApiData.tagline || "",
                vote_average:movieApiData.vote_average,
                runtime: movieApiData.runtime,
            }

            // Add movie to the database
            movie = await Movie.create(movieDetails);
        }

        const showsToCreate = [];
        showsInput.forEach(show =>{
            const showDate = show.date;
            show.time.forEach((time)=>{
                const dateTimeString = `${showDate}T${time}`;
                showsToCreate.push({
                    movie: movieId,
                    showDateTime: new Date(dateTimeString),
                    showPrice,
                    occupiedSeats: {},
                })
            })
        });

        if(showsToCreate.length > 0){
            await Show.insertMany(showsToCreate);
        }
        // Trigger inngest event
        await inngest.send({
            name:"app/show.added",
            data: {movieTitle: movie.title}
        });

        res.json({success: true, message: 'Show Added successfully'})
    }catch(error){
        console.error(error);
        res.json({success:false, message:error.message})
    }
}

// API to get all shows from the database

export const getShows = async(req,res) =>{
    try{
        const shows = await Show.find({cancelledAt:null,showDateTime: {$gte: new Date()}}).populate('movie').sort({showDateTime: 1});
        
        const movies = new Map();
        const screenings = [];
        for (const show of shows) {
            if (!show.movie) continue;
            const movieId = String(show.movie._id);
            movies.set(movieId, show.movie);
            screenings.push({
                movieId, showId: show._id, time: show.showDateTime,
                price: show.showPrice,
                remaining: Math.max(0, 90 - Object.keys(show.occupiedSeats || {}).length)
            });
        }
        res.set('Cache-Control','no-store').json({success:true, shows:[...movies.values()], screenings})
    }catch(error){
        res.json({success: false, message: error.message});
    }
}

// API to get a single show from the database
export const getShow = async(req ,res) =>{
    try{
        const {movieId} = req.params;
        if (!movieId) {
            return res.json({success: false, message: "A valid movieId is required."});
        }
        // get all upcoming shows for the movie
        const shows = await Show.find({cancelledAt:null,movie: movieId, showDateTime:{$gte: new Date()}})

        const movie = await Movie.findById(movieId);
        const dateTime = {};

        shows.forEach((show) =>{
            const date = show.showDateTime.toISOString().split("T")[0];
            if(!dateTime[date]){
                dateTime[date] = [];
            }
            dateTime[date].push({time: show.showDateTime, showId: show._id, price:show.showPrice});
        })
        res.json({success: true , movie,dateTime})
    }catch(error){
        res.json({success: false, message: error.message});
    }
}

